# StoreScout – New Shopify Store Finder

Finds newly launched Shopify stores and turns them into leads, like FisherLeads, hosted free on GitHub.

## How it works
- **Auto-collector (GitHub Actions):** every 6 hours, `collector/collect.mjs` runs on GitHub's servers and gathers **all** new stores launched since `since` (1 Dec 2026), forever:
  1. downloads the free daily list of newly registered domains (whoisds.com) and DNS-checks every domain: anything pointing to Shopify's servers is a Shopify store
  2. searches certificate logs (crt.sh) with a broad word list (or only your niche, if `keywords` is set) and checks the platform of each new site
  3. collects store name, platform, category, country, currency, product count, price range, launch date, theme, apps, emails and social links, plus the gaps you can pitch
  4. skips stores launched before `since`, and saves the rest to `data/stores/YYYY-MM-DD.json` (one file per day)
- **Niche box (website):** empty = every store in the database. Type a niche (e.g. `skincare, pet`) = only matching stores, and "Find & check" searches only that niche. Stores you paste in "Check your own list" always show.
- **Filters (all free):** Platform (Shopify, WooCommerce, Wix, Squarespace, BigCommerce…), Country, Category (Beauty, Fashion, Pets, Home…) and Launched (24 hours to 90 days).
- **Website:** loads the database automatically. You can filter, mark lead status, hide stores, export CSV, and still run manual searches or paste your own list.

## Setup (one time, about 5 minutes)
1. Create a new GitHub repo (public is easiest; Actions minutes are unlimited on public repos).
2. Upload **everything in this folder, keeping the folder structure**, including the hidden `.github` folder:
   ```
   index.html  style.css  script.js  README.md
   .github/workflows/collect.yml
   collector/collect.mjs  collector/config.json
   detect.js  api/fetch.js
   data/index.json  data/checked.json  data/stores/.gitkeep
   ```
   Tip: on the GitHub website, drag the whole unzipped folder contents into "Add file → Upload files". If `.github` doesn't upload (hidden on Mac/Windows), create the file manually: Add file → Create new file → name it `.github/workflows/collect.yml` and paste the contents.
3. **Settings → Actions → General → Workflow permissions →** choose **Read and write permissions** → Save.
4. **Settings → Pages →** Deploy from a branch → `main` / `(root)` → Save.
5. **Actions tab →** "Collect new Shopify stores" → **Run workflow** to fill the database right away. After that it runs on its own every 6 hours.

Your site: `https://<username>.github.io/<repo>/`

## Host on Vercel (recommended)
Vercel runs the built-in fetch helper `api/fetch.js`, so "Check your own list" and "Find & check" work reliably.
Free public proxies (used on GitHub Pages) are often blocked, so checks there can fail.
1. vercel.com → Continue with GitHub → Add New → Project → import StoreScout
2. Framework preset: **Other** → Deploy
The top bar of the site shows "Fetch helper: built-in (Vercel) ✓" when it's working.

## Tuning
Edit `collector/config.json`:
- `since` – only keep stores launched on or after this date.
- `keywords` – leave `[]` to collect all stores; add words (e.g. `["skincare", "pet"]`) to make the robot collect only those niches.
- `newlyRegistered`, `nrdDaysAgo`, `dnsConcurrency`, `dnsMinutes` – the newly-registered-domains + DNS source.
- `platforms` – which platforms the collector keeps (remove any you don't want).
- `maxChecksPerRun`, `concurrency`, `lookbackDays`, `certLogMinutes`, `timeBudgetMinutes`, `lookupRegistrationDate`.

## Limits (honest)
- Shopify has no public list of new stores, so this uses the same public signals lead tools use. It won't catch stores that only use their free `.myshopify.com` address (no custom domain = no new certificate).
- crt.sh is free and sometimes overloaded; a run that gets nothing just tries again 6 hours later.
- GitHub pauses scheduled workflows in repos with no activity for 60 days. The robot's own commits normally keep it active; if GitHub ever emails you that it was disabled, open the Actions tab and click Enable.
- Size is not unlimited: GitHub repos work best under ~1 GB and data files under 100 MB each. Daily files keep each file small for tens of thousands of stores a month. If it gets very large, move old months to another repo or a database such as Supabase.
- When contacting leads, follow anti-spam laws and Fiverr's Terms of Service.
