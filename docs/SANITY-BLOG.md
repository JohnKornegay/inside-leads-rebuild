# Insights posts from Sanity

Posts written in Sanity (project `sl6ajbk0`, dataset `production`) are built into
static pages when Vercel builds the site. Hand-built posts in `blog/` keep working
and always win over a Sanity post with the same address.

The editing studio lives outside this repo, in `C:\Sites\insideleads-studio`
(`npm run dev`, then http://localhost:3333).

## How it works

- `vercel.json` runs `node scripts/build-sanity-posts.mjs` on every deploy. It reads
  **published** posts whose publish date has passed, writes `blog/<slug>/index.html`,
  adds a card to the Insights page and an entry to `sitemap.xml`.
- If Sanity can't be reached the build fails, so Vercel keeps the last good version.
- Generated pages are build output. If you run the script locally, don't commit them.

## Connect it (once, in your accounts)

1. **Vercel deploy hook.** Vercel > the site's project > Settings > Git > Deploy Hooks.
   Create one for branch `main`. Treat the URL like a password.
2. **Publish = rebuild.** Sanity > project `sl6ajbk0` > API > Webhooks > Create:
   paste the deploy hook URL, dataset `production`, trigger on Create, Update and
   Delete, filter `_type == "post"`, and leave "Trigger webhook when drafts are
   modified" **off**.
3. **Daily rebuild for scheduled posts.** GitHub > this repo > Settings > Secrets and
   variables > Actions > New repository secret: `VERCEL_DEPLOY_HOOK_URL` = the hook URL.

## Write and publish a post

- Fill in Title, Slug, Publish date, Category, Header image (with alt text) and the
  SEO tab, then press **Publish**. It's on the site in about a minute.
- To schedule, set a future Publish date and press Publish. It appears at the first
  daily rebuild (about 5 am Eastern) after that time.
- The dataset is public: anything **published** can be read through Sanity's API,
  even before its date. Drafts can't. Never put client details in Sanity.
