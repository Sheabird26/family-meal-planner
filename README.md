# Family Meal Planner

A phone-friendly weekly meal planner and grocery list that a whole household
shares — everyone sees the same plan from any device, with no logins to hand
out. It can push the week's groceries to a [Skylight](https://www.skylightframe.com/)
calendar's grocery list, and write the week's dinners onto the Skylight meal
calendar so the frame on the wall reads "Tue — Chicken Tacos".

No build step, no framework, no database to run. One HTML file plus a handful of
serverless functions.

> **Screenshot:** _add a phone screenshot or short GIF of the weekly plan and the
> grocery list here_

**Who it's for:** households that plan dinners on a Sunday, shop once a week,
and want everyone to see the same list without a shared app account.

## What it does

- **Plan the week** — pick a dinner per night from your dish library, mark "easy
  nights", or let it suggest a week for you.
- **Sensible rotation** — avoids repeating what you ate recently and keeps pasta
  nights apart.
- **Grocery list builds itself** — ingredients from the week's dinners plus your
  weekly staples, as one flat list in store-aisle order with department tags.
  Everything starts checked ("buy"); uncheck what you already have.
- **Add a meal two ways** — type a name and it searches the web for a well-rated
  recipe, or paste a recipe URL and it reads that exact page.
- **Weather per night** — so you know which evening is a good one to grill.
- **Shared, live** — state syncs through Netlify Blobs; two phones stay in step.

## Adapt it to your household

Most of what's personal lives in a few places, so you can make it yours in
about 15 minutes:

1. **Stores:** edit `STORES` and `STORE_MULT` in `public/index.html` to list the
   places you shop.
2. **Dishes:** replace the starter dish library in the Meals tab with your own
   family favorites.
3. **Staples:** update the weekly staples so they match what you always run out
   of.
4. **Location:** set `WEATHER_LAT` / `WEATHER_LON` (or the Xweather variables)
   for your area.
5. **Skylight (optional):** skip this entirely if you don't use a Skylight frame.
   The planner and grocery list work on their own.

## Recipe import, in detail

Pasting a link costs nothing and needs no API key: the server reads the page's
own [schema.org Recipe](https://schema.org/Recipe) structured data, so you get
the author's exact ingredient lines, the steps, and the rating. Most major
recipe sites publish this.

Typing a plain dish name instead uses the Anthropic API's web search tool to go
find a well-rated recipe. That path needs `ANTHROPIC_API_KEY` and is billed per
search. If the API call fails for any reason, it falls back to generating a
standard ingredient list so you never hit a dead end.

## Layout

```
public/index.html                     the whole app (UI + logic)
netlify/functions/state.mjs           shared planner data (GET/PUT, Netlify Blobs)
netlify/functions/weather.mjs         7-day forecast (Xweather, falls back to Open-Meteo)
netlify/functions/ingredients.mjs     recipe import: paste a link, or search by name
netlify/functions/skylight-push.mjs   push the grocery list to Skylight
netlify/functions/skylight-meals.mjs  write the week's dinners to the Skylight meal calendar
netlify/lib/skylight.mjs              Skylight API client (refresh-token auth)
```

## Deploy

1. Put this folder in a GitHub repo.
2. On [netlify.com](https://netlify.com): **Add new site → Import from GitHub**.
   Build command: none. Publish directory: `public`.
3. Set environment variables under **Site config → Environment variables** — see
   `.env.example` for the full list. All are optional except the Skylight token,
   and the app degrades gracefully without each one.
4. Deploy. When you change function code, redeploy with
   `netlify deploy --prod --skip-functions-cache` — without that flag Netlify
   reuses the cached function bundle and your change silently won't ship.

## Configuration notes

**Weather** defaults to NYC. Set `WEATHER_ZIP` / `WEATHER_LOCATION` (used by
Xweather) and `WEATHER_LAT` / `WEATHER_LON` (used by the Open-Meteo fallback)
for your area. Without `XWEATHER_CLIENT_ID` / `XWEATHER_CLIENT_SECRET` it uses
Open-Meteo, which needs no key. Forecasts are cached per calendar week.

**Anthropic key** must be **scoped to a workspace** — create it at
console.anthropic.com and pick a workspace in the Create Key dialog. A personal
/ unscoped key authenticates but is then rejected by the Messages API.

**Stores and prices** are placeholders (`Budget grocer` / `Supermarket` /
`Premium market`) with rough multipliers. Edit `STORES` and `STORE_MULT` in
`public/index.html` to match where you actually shop. Prices are rough national
averages for budgeting, not real-time pricing.

**Dish library** ships with a starter set. Add, edit, or delete freely in the
Meals tab — it's your data.

## Skylight integration

Skylight has no public API. This talks to the same endpoints their app uses,
authenticating with a **refresh token**, which means:

- **It is unofficial and may break** if Skylight changes their backend.
- **The refresh token rotates on every use.** Only one client may hold the
  token chain. If you also run a local Skylight MCP server or similar, retire it
  — otherwise the two invalidate each other and both stop working.
- To seed `SKYLIGHT_REFRESH_TOKEN`, obtain a refresh token from a Skylight
  client you control and set it in Netlify. The server persists each rotated
  token in Netlify Blobs from then on, so you set it once.

## Security

There is **no authentication**. Anyone with the URL can read and edit the
planner and push to the connected Skylight. That's a deliberate tradeoff for a
household tool on an unguessable URL — but do not treat the URL as private, and
consider Netlify's password protection or an access code if that matters to you.

No secrets live in this repo. Everything sensitive is read from environment
variables at runtime; `.env` is gitignored and `.env.example` lists names only.

## License

MIT — do whatever you like with it.
