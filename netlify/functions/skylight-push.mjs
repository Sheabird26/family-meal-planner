// POST /api/skylight-push  { items: [{label, qty}] or ["label", ...], listId?, dedupe?:true }
// Adds the week's grocery items to the family's Skylight grocery list.
// Runs server-side with the stored refresh token, so EITHER spouse can call it
// from any device (phone included) — no local Mac server, no Claude in the loop.
import { resolveFrameId, listLists, getListItems, addListItem, pickGroceryList } from "../lib/skylight.mjs";

const norm = (s) => String(s || "").trim().toLowerCase();

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  let payload;
  try { payload = await req.json(); } catch { return json({ error: "Invalid JSON body" }, 400); }

  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  const labels = rawItems
    .map((it) => (typeof it === "string" ? it : [it.label, it.qty].filter(Boolean).join(" — ")))
    .map((s) => String(s).trim())
    .filter(Boolean);

  if (!labels.length) return json({ error: "No items to push" }, 400);

  try {
    const frameId = await resolveFrameId();
    let listId = payload.listId;
    if (!listId) {
      const lists = await listLists(frameId);
      const grocery = pickGroceryList(lists);
      if (!grocery) return json({ error: "No grocery list found on the Skylight" }, 422);
      listId = grocery.id;
    }

    let skip = new Set();
    if (payload.dedupe !== false) {
      // Skip items already pending (unchecked) on the list, so we don't duplicate.
      const existing = await getListItems(frameId, listId);
      skip = new Set(
        existing
          .filter((i) => (i.attributes ? i.attributes.status : i.status) !== "completed")
          .map((i) => norm((i.attributes ? i.attributes.label : i.label) || ""))
      );
    }

    const added = [];
    const skipped = [];
    for (const label of labels) {
      // match on the item name before any " — qty" suffix
      const key = norm(label.split(" — ")[0]);
      if (skip.has(key) || skip.has(norm(label))) { skipped.push(label); continue; }
      await addListItem(frameId, listId, label);
      added.push(label);
      skip.add(key);
    }

    return json({ ok: true, listId, added, skipped, addedCount: added.length, skippedCount: skipped.length });
  } catch (e) {
    return json({ error: String(e.message || e) }, 502);
  }
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export const config = { path: "/api/skylight-push" };
