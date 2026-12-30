# Horizons guild crafters

A lookup page for a World of Warcraft guild's professions: who knows which recipe, which recipes nobody knows yet, and members by profession and skill. The data comes from the Battle.net API and refreshes itself every few hours.

Live at https://horizons-crafters.pages.dev

## How it works

```
Battle.net API  ->  refresher (cron Worker)  ->  KV  ->  site (Cloudflare Pages)  ->  browser
```

- **`refresher/`** is a Cloudflare Worker on a 5-minute cron. A full refresh is about 700 API calls, more than one free-plan invocation may make, so the work is a queue of one-fetch tasks stored in KV. Each run takes up to 25 tasks, appends the rows they produce, and the run that empties the queue publishes the result. A new refresh starts 4 hours after the previous one started.
- **`site/`** is a Cloudflare Pages project. `public/index.html` is the whole page. `functions/[[path]].js` serves `members.json`, `recipes.json` and `meta.json` from KV, and `public/_routes.json` keeps every other request a plain static asset.
- **`test/run-local.mjs`** runs the refresh logic end to end against the real API with an in-memory KV, and reports what each run would cost.

It is built to stay inside Cloudflare's free plan:

| | Used | Free limit |
|---|---|---|
| Subrequests per run (API and KV) | about 35 | 50 |
| CPU per run | about 3 ms | 10 ms |
| KV writes | about 65 per refresh, about 400 a day | 1,000 a day |

## API calls

All against `https://us.api.blizzard.com` with a client-credentials token from `https://oauth.battle.net/token`.

| Purpose | Path | Namespace |
|---|---|---|
| Guild roster | `/data/wow/guild/{guild}/roster` | `profile-forever-us` |
| Guild crest settings (emblem, border, colours) | `/data/wow/guild/{guild}` | `profile-forever-us` |
| Crest emblem and border images | `/data/wow/media/guild-crest/{emblem\|border}/{id}` | `static-forever-us` |
| A character's professions and known recipes | `/profile/wow/character/{slug}/professions` | `profile-forever-us` |
| List of professions | `/data/wow/profession/index` | `static-forever-us` |
| A profession's skill tiers | `/data/wow/profession/{id}` | `static-forever-us` |
| Recipes in a skill tier | `/data/wow/profession/{id}/skill-tier/{tierId}` | `static-forever-us` |

## Running it for your own guild

You need a Battle.net API client (https://community.developer.battle.net/access/clients) and a Cloudflare account. The free plan of each is enough.

1. Set the guild slug, namespaces and class names at the top of `refresher/src/refresh.js`.
2. Create a KV namespace and put its id in both `wrangler.toml` files. Put your account id in `refresher/wrangler.toml`.
   ```
   npx wrangler@4 kv namespace create crafters-data
   ```
3. Export `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, then create the Pages project and deploy both pieces.
   ```
   npx wrangler@4 pages project create <name> --production-branch main
   npm run deploy
   ```
4. Give the Worker its Battle.net credentials.
   ```
   cd refresher
   npx wrangler@4 secret put BNET_CLIENT_ID
   npx wrangler@4 secret put BNET_CLIENT_SECRET
   ```

The first refresh starts within 15 minutes and publishes about two and a half hours later. Until then the data files return 503 and the page says it could not load.

## Development

```
npm run test:local   # full refresh against the real API, in memory; needs BNET_CLIENT_ID and BNET_CLIENT_SECRET
npm run dev:site     # serve the site locally
```

The "Hyjal recipes" tab is a hand-written list of 76 recipes (72 armor pieces and 4 flasks) in `site/public/index.html`; everything else is derived from the API.

Not affiliated with or endorsed by Blizzard Entertainment. World of Warcraft is a trademark of Blizzard Entertainment, Inc.
