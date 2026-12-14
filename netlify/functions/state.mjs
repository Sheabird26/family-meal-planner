// GET  /api/state -> { state, updatedAt } | { state: null }   (shared planner data)
// PUT  /api/state  { state }  -> { ok, updatedAt }
// One shared document for the whole planner (library, week, staples, grocery),
// stored in Netlify Blobs so both spouses read/write the same copy.
import { getStore } from "@netlify/blobs";

export default async (req) => {
  const store = getStore("planner");

  if (req.method === "GET") {
    try {
      const rec = await store.get("state", { type: "json" });
      if (!rec) return json({ state: null });
      return json({ state: rec.state ?? rec, updatedAt: rec.updatedAt || null });
    } catch (e) {
      return json({ error: String(e.message || e) }, 502);
    }
  }

  if (req.method === "PUT" || req.method === "POST") {
    let body;
    try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
    if (!body || typeof body.state !== "object" || body.state === null) {
      return json({ error: "Body must be { state: {...} }" }, 400);
    }
    const updatedAt = Date.now();
    try {
      await store.setJSON("state", { state: body.state, updatedAt });
      return json({ ok: true, updatedAt });
    } catch (e) {
      return json({ error: String(e.message || e) }, 502);
    }
  }

  return json({ error: "Use GET or PUT" }, 405);
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}

export const config = { path: "/api/state" };
