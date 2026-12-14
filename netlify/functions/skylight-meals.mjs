// POST /api/skylight-meals   { meals: [{ date: "YYYY-MM-DD", name, description? }] }
// Writes the week's dinners onto the Skylight MEAL CALENDAR, so the frame shows
// "Tuesday — Chicken Tacos". Deliberately passes add_to_grocery_list: false:
// saving the menu must never touch next week's grocery list.
import {
  resolveFrameId,
  listMealCategories,
  listMealSittings,
  planMeal,
  pickDinnerCategory,
} from "../lib/skylight.mjs";

const norm = (s) => String(s || "").trim().toLowerCase();
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  let payload;
  try { payload = await req.json(); } catch { return json({ error: "Invalid JSON body" }, 400); }

  const meals = (Array.isArray(payload.meals) ? payload.meals : [])
    .map((m) => ({
      date: String(m.date || "").trim(),
      name: String(m.name || "").trim(),
      description: m.description ? String(m.description) : undefined,
    }))
    .filter((m) => m.name && isDate(m.date));

  if (!meals.length) return json({ error: "No meals to save (need name + YYYY-MM-DD date)" }, 400);

  try {
    const frameId = await resolveFrameId();

    const cats = await listMealCategories(frameId);
    const dinner = pickDinnerCategory(cats);
    if (!dinner) return json({ error: "No meal categories found on the Skylight" }, 422);

    // Dedupe against what's already on the calendar in this span.
    const dates = meals.map((m) => m.date).sort();
    const existing = await listMealSittings(frameId, dates[0], dates[dates.length - 1]);
    const already = new Set();
    for (const s of existing) {
      const a = (s && s.attributes) || s || {};
      const label = norm(a.summary);
      const insts = Array.isArray(a.instances) ? a.instances : [];
      for (const d of insts) already.add(`${String(d).slice(0, 10)}|${label}`);
    }

    const saved = [];
    const skipped = [];
    for (const m of meals) {
      if (already.has(`${m.date}|${norm(m.name)}`)) { skipped.push(m); continue; }
      await planMeal(frameId, {
        mealCategoryId: dinner.id,
        date: m.date,
        summary: m.name,
        description: m.description,
        addToGroceryList: false,
      });
      saved.push(m);
      already.add(`${m.date}|${norm(m.name)}`);
    }

    return json({
      ok: true,
      categoryId: dinner.id,
      saved: saved.map((m) => `${m.date} ${m.name}`),
      skipped: skipped.map((m) => `${m.date} ${m.name}`),
      savedCount: saved.length,
      skippedCount: skipped.length,
    });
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

export const config = { path: "/api/skylight-meals" };
