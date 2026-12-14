// POST /api/ingredients
//   { dish }        -> Claude WEB-SEARCHES for a well-rated recipe
//   { dish?, url }  -> reads that specific recipe page
// Returns { ingredients: [{item, qty}], steps?, source?: {url, title, rating} }
//
// Link mode first tries the page's own schema.org JSON-LD Recipe data, which is
// free, fast and gives the author's exact ingredient lines. Only if that's
// missing do we spend tokens on Claude's web_fetch. Name mode uses Claude's
// server-side web_search so "best rated" means actually looked up, not recalled.
const MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
const looksUrl = (s) => /^https?:\/\/\S+$/i.test(String(s || "").trim());

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  let body;
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }

  const rawDish = String(body.dish || "").trim().slice(0, 160);
  const url = String(body.url || (looksUrl(rawDish) ? rawDish : "")).trim();
  const dish = looksUrl(rawDish) ? "" : rawDish;
  if (!dish && !url) return json({ error: "Missing dish or url" }, 400);

  // ---- Link mode: try the page's structured recipe data, no API key needed.
  if (url) {
    try {
      const parsed = await fromJsonLd(url);
      if (parsed && parsed.ingredients.length) return json(parsed);
    } catch { /* fall through to Claude */ }
  }

  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    return json({ error: "Auto-fill not configured", ingredients: [] }, 501);
  }

  // A readable name to fall back on, even when all we were given is a link.
  const fallbackName = dish || nameFromUrl(url);

  // Attempt 1: with the right web tool for the job.
  const first = url
    ? await callClaude(key, {
        prompt: `Read this recipe page and extract it: ${url}\n\n` + SHAPE,
        tools: [{ type: "web_fetch_20250910", name: "web_fetch", max_uses: 3 }],
        beta: "web-fetch-2025-09-10",
      })
    : await callClaude(key, {
        prompt:
          `Search the web for the best-rated, well-reviewed recipe for "${dish}" ` +
          `(prefer recipes with many high ratings from reputable cooking sites). ` +
          `Pick ONE and extract it.\n\n` + SHAPE,
        tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 4 }],
      });

  if (first.ok) return json(shape(first.obj));

  // Attempt 2: no tools. Costs the "best rated" sourcing, but still returns a
  // usable list when web search/fetch is unavailable (disabled for the org,
  // rate-limited, page unreachable). Auth/credit failures can't be rescued.
  if (!first.fatal && fallbackName) {
    const second = await callClaude(key, {
      prompt:
        `Give the standard ingredients to cook "${fallbackName}" for a family of four.\n\n` + SHAPE +
        `\nYou have no web access here: leave "source_url" and "rating" as "".`,
    });
    if (second.ok) {
      const out = shape(second.obj);
      out.degraded = "Couldn't reach the web — this is a standard version, not a rated recipe.";
      return json(out);
    }
  }

  return json({ error: friendly(first), ingredients: [] }, 502);
};

// One Messages API call. Returns {ok, obj} or {ok:false, status, text, fatal}.
// fatal = retrying without tools won't help (bad key, no credit).
async function callClaude(key, { prompt, tools, beta }) {
  try {
    const headers = {
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    };
    if (beta) headers["anthropic-beta"] = beta;

    const body = { model: MODEL, max_tokens: 2000, messages: [{ role: "user", content: prompt }] };
    if (tools) body.tools = tools;

    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers, body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, status: res.status, text, fatal: res.status === 401 || res.status === 403 || /credit/i.test(text) };
    }
    const data = await res.json();
    const out = (data.content || []).filter((c) => c.type === "text").map((c) => c.text || "").join("");
    const m = out.match(/\{[\s\S]*\}/);
    if (!m) return { ok: false, status: 200, text: "no JSON in reply", fatal: false };
    return { ok: true, obj: JSON.parse(m[0]) };
  } catch (e) {
    return { ok: false, status: 0, text: String(e.message || e), fatal: false };
  }
}

// Plain-English version of an API failure, so the toast is actionable.
function friendly(r) {
  if (r.status === 401 || r.status === 403) return "API key rejected — set a valid ANTHROPIC_API_KEY in Netlify";
  if (/credit/i.test(r.text || "")) return "Anthropic account is out of credit";
  if (r.status === 429) return "Rate limited by Anthropic — try again in a moment";
  if (r.status === 404) return `Model "${MODEL}" not found for this key`;
  return `Auto-fill failed (HTTP ${r.status}) ${String(r.text || "").slice(0, 120)}`;
}

// "https://site.com/recipes/best-beef-tacos-12345" -> "best beef tacos"
function nameFromUrl(u) {
  try {
    const seg = new URL(u).pathname.split("/").filter(Boolean).pop() || "";
    return seg.replace(/\.(html?|php|aspx)$/i, "").replace(/[-_]+/g, " ")
      .replace(/\b\d{3,}\b/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
  } catch { return ""; }
}

const SHAPE =
  `Reply with ONLY this JSON object, no prose:\n` +
  `{"title": string, "source_url": string, "rating": string,\n` +
  ` "ingredients": [{"item": string, "qty": string}],\n` +
  ` "steps": [string]}\n` +
  `"item" is the plain grocery name only (e.g. "ground beef", not "1 lb ground beef, divided"). ` +
  `"qty" is a shopping quantity like "1.5 lb", "1 jar", "2". ` +
  `Scale to a family of four. 5-15 ingredients. "rating" like "4.8 (2,300 reviews)" or "" if unknown.`;

function shape(obj) {
  const ingredients = (Array.isArray(obj.ingredients) ? obj.ingredients : [])
    .filter((x) => x && x.item)
    .slice(0, 25)
    .map((x) => ({ item: String(x.item).slice(0, 80), qty: String(x.qty || "").slice(0, 30) }));
  const steps = Array.isArray(obj.steps) ? obj.steps.map(String) : [];
  const out = { ingredients };
  if (steps.length) out.steps = steps;
  if (obj.source_url || obj.title) {
    out.source = {
      url: String(obj.source_url || "").slice(0, 400),
      title: String(obj.title || "").slice(0, 160),
      rating: String(obj.rating || "").slice(0, 60),
    };
  }
  return out;
}

// ---- schema.org JSON-LD Recipe extraction -------------------------------
async function fromJsonLd(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; FamilyMealPlanner/1.0)", Accept: "text/html" },
    redirect: "follow",
  });
  if (!res.ok) return null;
  const html = await res.text();

  const blocks = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => m[1].trim());

  for (const b of blocks) {
    let data;
    try { data = JSON.parse(b); } catch { continue; }
    const recipe = findRecipe(data);
    if (!recipe) continue;

    const lines = (Array.isArray(recipe.recipeIngredient) ? recipe.recipeIngredient : [])
      .map((s) => String(s).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    if (!lines.length) continue;

    const ingredients = lines.slice(0, 25).map(splitQty);
    const steps = flattenInstructions(recipe.recipeInstructions);
    const rating = recipe.aggregateRating
      ? `${recipe.aggregateRating.ratingValue || ""}${recipe.aggregateRating.ratingCount ? ` (${recipe.aggregateRating.ratingCount} reviews)` : ""}`.trim()
      : "";

    const out = { ingredients };
    if (steps.length) out.steps = steps;
    out.source = { url, title: String(recipe.name || "").slice(0, 160), rating: rating.slice(0, 60) };
    return out;
  }
  return null;
}

function findRecipe(node, depth = 0) {
  if (!node || depth > 6) return null;
  if (Array.isArray(node)) {
    for (const n of node) { const r = findRecipe(n, depth + 1); if (r) return r; }
    return null;
  }
  if (typeof node !== "object") return null;
  const t = node["@type"];
  const types = Array.isArray(t) ? t.map(String) : t ? [String(t)] : [];
  if (types.some((x) => x.toLowerCase() === "recipe") && node.recipeIngredient) return node;
  if (node["@graph"]) return findRecipe(node["@graph"], depth + 1);
  return null;
}

function flattenInstructions(ins, depth = 0) {
  if (!ins || depth > 4) return [];
  if (typeof ins === "string") {
    return ins.replace(/<[^>]*>/g, " ").split(/\r?\n|\.\s+(?=[A-Z])/)
      .map((s) => s.replace(/\s+/g, " ").trim()).filter((s) => s.length > 3).slice(0, 30);
  }
  if (Array.isArray(ins)) return ins.flatMap((i) => flattenInstructions(i, depth + 1)).slice(0, 30);
  if (typeof ins === "object") {
    if (ins.itemListElement) return flattenInstructions(ins.itemListElement, depth + 1);
    if (ins.text) return flattenInstructions(String(ins.text), depth + 1);
  }
  return [];
}

// "1 1/2 lb ground beef, divided" -> { qty: "1 1/2 lb", item: "ground beef" }
const UNITS = "cups?|cup|tbsps?|tablespoons?|tsps?|teaspoons?|lbs?|pounds?|ozs?|ounces?|g|grams?|kg|ml|l|liters?|cloves?|cans?|jars?|packages?|pkgs?|bags?|boxes?|bunch(?:es)?|slices?|sprigs?|pinch(?:es)?|quarts?|pints?";
function splitQty(line) {
  let s = line.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const re = new RegExp(`^((?:\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|[\\d.]+|[¼½¾⅓⅔⅛])(?:\\s*(?:to|-|–)\\s*[\\d./]+)?)\\s*(${UNITS})?\\b`, "i");
  const m = s.match(re);
  let qty = "";
  if (m) { qty = [m[1], m[2]].filter(Boolean).join(" ").trim(); s = s.slice(m[0].length).trim(); }
  s = s.replace(/^(of\s+)/i, "").split(",")[0].trim();
  return { item: s.slice(0, 80) || line.slice(0, 80), qty: qty.slice(0, 30) };
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}

export const config = { path: "/api/ingredients" };
