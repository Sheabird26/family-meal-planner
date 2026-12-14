// Skylight (unofficial) API client for serverless use.
// Mirrors how the skylight-mcp server talks to app.ourskylight.com:
//  - OAuth2 refresh_token grant at /oauth/token (client_id "skylight-mobile")
//  - header skylight-api-version: 2026-05-01
//  - JSON:API endpoints under /api
// Skylight ROTATES the refresh token on every refresh, so we persist the
// current token pair in Netlify Blobs and only refresh when the access token
// is near expiry — otherwise each call would burn (and invalidate) the stored
// refresh token.
import { getStore } from "@netlify/blobs";

const AUTH_BASE = "https://app.ourskylight.com";
const API_BASE = "https://app.ourskylight.com/api";
const API_VERSION = "2026-05-01";
const CLIENT_ID = "skylight-mobile";
const SKEW_MS = 60_000;

function tokenStore() {
  return getStore("skylight-auth");
}

async function refreshAccessToken(refreshToken) {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: CLIENT_ID,
    refresh_token: refreshToken,
  }).toString();
  const res = await fetch(`${AUTH_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    const hint = res.status === 400 || res.status === 401
      ? " (refresh token expired or revoked — re-seed SKYLIGHT_REFRESH_TOKEN)"
      : "";
    throw new Error(`Skylight token refresh failed: HTTP ${res.status}${hint} ${txt.slice(0, 200)}`);
  }
  const j = await res.json();
  if (!j.access_token) throw new Error("Skylight refresh returned no access_token");
  return {
    accessToken: j.access_token,
    refreshToken: j.refresh_token || refreshToken, // keep old if not rotated
    expiresAt: Date.now() + (typeof j.expires_in === "number" ? j.expires_in : 604800) * 1000,
  };
}

// Returns a valid access token, refreshing + persisting the rotated refresh
// token as needed. Seeds from the SKYLIGHT_REFRESH_TOKEN env var on first use.
export async function getAccessToken() {
  const store = tokenStore();
  let tok = null;
  try { tok = await store.get("token", { type: "json" }); } catch { tok = null; }

  if (tok && tok.accessToken && tok.expiresAt && Date.now() < tok.expiresAt - SKEW_MS) {
    return tok.accessToken;
  }

  const refreshToken = (tok && tok.refreshToken) || process.env.SKYLIGHT_REFRESH_TOKEN;
  if (!refreshToken) {
    throw new Error("No Skylight refresh token available. Set the SKYLIGHT_REFRESH_TOKEN environment variable.");
  }
  const fresh = await refreshAccessToken(refreshToken);
  try { await store.setJSON("token", fresh); } catch { /* best-effort cache */ }
  return fresh.accessToken;
}

async function api(method, path, body) {
  const accessToken = await getAccessToken();
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "skylight-api-version": API_VERSION,
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Skylight ${method} ${path} failed: HTTP ${res.status} ${txt.slice(0, 200)}`);
  }
  if (res.status === 204) return null;
  const txt = await res.text();
  return txt ? JSON.parse(txt) : null;
}

export async function resolveFrameId() {
  if (process.env.SKYLIGHT_FRAME_ID) return process.env.SKYLIGHT_FRAME_ID;
  const r = await api("GET", "/frames");
  const frames = (r && r.data) || [];
  if (!frames.length) throw new Error("No Skylight frames found on this account.");
  return String(frames[0].id);
}

export async function listLists(frameId) {
  const r = await api("GET", `/frames/${frameId}/lists`);
  return (r && r.data) || [];
}

export async function getListItems(frameId, listId) {
  const r = await api("GET", `/frames/${frameId}/lists/${listId}/list_items`);
  return (r && r.data) || [];
}

export async function addListItem(frameId, listId, label) {
  return api("POST", `/frames/${frameId}/lists/${listId}/list_items`, { label });
}

// Bulk-remove items from a list by id (Skylight's bulk_destroy). Returns the
// number requested. Chunks to stay well under any request-size limit.
export async function deleteListItems(frameId, listId, ids) {
  const all = (ids || []).map(String).filter(Boolean);
  for (let i = 0; i < all.length; i += 100) {
    const chunk = all.slice(i, i + 100);
    await api("DELETE", `/frames/${frameId}/lists/${listId}/list_items/bulk_destroy`, { ids: chunk });
  }
  return all.length;
}

// ---- Meal planner (the frame's meal calendar, separate from the lists) ----
// LIVE paths: GET /frames/{f}/meals/categories, GET /frames/{f}/meals/sittings
// (date_min + date_max both required), POST /frames/{f}/meals/sittings.
export async function listMealCategories(frameId) {
  const r = await api("GET", `/frames/${frameId}/meals/categories`);
  return (r && r.data) || [];
}

export async function listMealSittings(frameId, dateMin, dateMax) {
  const qs = new URLSearchParams({ date_min: dateMin, date_max: dateMax }).toString();
  const r = await api("GET", `/frames/${frameId}/meals/sittings?${qs}`);
  return (r && r.data) || [];
}

// summary must be blank when meal_recipe_id is set, so we only ever send a name.
export async function planMeal(frameId, { mealCategoryId, date, summary, description, addToGroceryList = false }) {
  const body = {
    meal_category_id: mealCategoryId,
    date,
    summary,
    add_to_grocery_list: !!addToGroceryList,
  };
  if (description) body.description = description;
  return api("POST", `/frames/${frameId}/meals/sittings`, body);
}

// The frame's dinner slot — by label, else the first enabled category.
export function pickDinnerCategory(cats) {
  const attr = (c) => (c && c.attributes) || c || {};
  return (
    cats.find((c) => String(attr(c).label || "").toLowerCase() === "dinner") ||
    cats.find((c) => attr(c).enabled) ||
    cats[0] ||
    null
  );
}

// Pick the default grocery list (JSON:API attributes), else the first "shopping"
// list, else the first list on the frame.
export function pickGroceryList(lists) {
  const attr = (l) => (l && l.attributes) || {};
  return (
    lists.find((l) => attr(l).default_grocery_list) ||
    lists.find((l) => attr(l).kind === "shopping") ||
    lists[0] ||
    null
  );
}
