// GET /api/weather -> { updated, location, days: { "YYYY-MM-DD": {hi,lo,cond,pop} } }
// Forecast for the location set by WEATHER_ZIP / WEATHER_LAT / WEATHER_LON.
// Primary source: Xweather (api.aerisapi.com), using XWEATHER_CLIENT_ID +
// XWEATHER_CLIENT_SECRET. To stay well under the 15K/mo free tier, the result
// is cached PER CALENDAR WEEK — the first load of a new week makes the one real
// request, every other load that week serves the stored copy (~52 calls/year).
// If the Xweather creds are missing or the call fails, falls back to Open-Meteo
// (free, no key) so weather never just vanishes.
import { getStore } from "@netlify/blobs";

const ZIP = process.env.WEATHER_ZIP || "10001";
const LAT = process.env.WEATHER_LAT || "40.75";
const LOCATION = process.env.WEATHER_LOCATION || ZIP;

// ISO-ish year+week key, e.g. "2026-W50" — changes once a week (Mondays).
function weekKey(d = new Date()) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = (t.getUTCDay() + 6) % 7;          // 0 = Monday
  t.setUTCDate(t.getUTCDate() - day + 3);        // Thursday of this week
  const firstThu = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((t - firstThu) / 86400000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export default async () => {
  const store = getStore("weather");
  const wk = weekKey();

  // Serve this week's cached forecast if we already have it.
  try {
    const cached = await store.get("current", { type: "json" });
    if (cached && cached.week === wk && cached.payload) { delete cached.payload.source; return json(cached.payload); }
  } catch { /* ignore */ }

  // One real fetch for the new week.
  let payload = null;
  try {
    payload = await fetchXweather();
  } catch { payload = null; }
  if (!payload) {
    try { payload = await fetchOpenMeteo(); } catch { payload = null; }
  }

  if (payload) {
    try { await store.setJSON("current", { week: wk, fetchedAt: Date.now(), payload }); } catch { /* best effort */ }
    return json(payload);
  }

  // Last resort: any stale cache.
  try {
    const cached = await store.get("current", { type: "json" });
    if (cached && cached.payload) { delete cached.payload.source; return json(cached.payload); }
  } catch { /* ignore */ }
  return json({ error: "Weather unavailable" }, 502);
};

async function fetchXweather() {
  const id = process.env.XWEATHER_CLIENT_ID, secret = process.env.XWEATHER_CLIENT_SECRET;
  if (!id || !secret) return null;
  const url = `https://api.aerisapi.com/forecasts/${ZIP}?format=json&filter=daily&limit=7` +
    `&client_id=${encodeURIComponent(id)}&client_secret=${encodeURIComponent(secret)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Xweather HTTP ${res.status}`);
  const data = await res.json();
  if (!data || data.success === false) throw new Error("Xweather: " + (data && data.error ? data.error.description : "no data"));
  const periods = (data.response && data.response[0] && data.response[0].periods) || [];
  if (!periods.length) throw new Error("Xweather: empty periods");
  const days = {};
  for (const p of periods) {
    const date = (p.dateTimeISO || "").slice(0, 10) || (p.validTime ? new Date(p.validTime * 1000).toISOString().slice(0, 10) : null);
    if (!date) continue;
    days[date] = {
      hi: num(p.maxTempF),
      lo: num(p.minTempF),
      cond: p.weatherPrimary || p.weather || "",
      pop: num(p.pop),
    };
  }
  return { updated: new Date().toISOString().slice(0, 10), location: LOCATION, days };
}

async function fetchOpenMeteo() {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}` +
    `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code` +
    `&temperature_unit=fahrenheit&timezone=America%2FNew_York&forecast_days=7`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const d = await res.json();
  const t = d.daily.time, hi = d.daily.temperature_2m_max, lo = d.daily.temperature_2m_min,
    pop = d.daily.precipitation_probability_max, code = d.daily.weather_code;
  const days = {};
  for (let i = 0; i < t.length; i++) days[t[i]] = { hi: hi[i], lo: lo[i], cond: wmo(code[i]), pop: pop[i] };
  return { updated: new Date().toISOString().slice(0, 10), location: LOCATION, days };
}

function num(v) { return typeof v === "number" ? v : (v == null ? null : Number(v)); }
function wmo(code) {
  if (code === 0) return "Clear";
  if (code === 1 || code === 2) return "Partly cloudy";
  if (code === 3) return "Cloudy";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 57) return "Drizzle";
  if (code >= 61 && code <= 67) return "Rain";
  if (code >= 71 && code <= 77) return "Snow";
  if (code >= 80 && code <= 82) return "Rain";
  if (code >= 85 && code <= 86) return "Snow";
  if (code >= 95) return "Storms";
  return "";
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" },
  });
}

export const config = { path: "/api/weather" };
