# StoreScout – New Shopify Store Finder

Finds newly launched Shopify stores and turns them into leads, like FisherLeads, hosted free on GitHub.

## How it works
- **Auto-collector (GitHub Actions):** every 6 hours, `collector/collect.mjs` runs on GitHub's servers. It:
  1. pulls domains that just got an SSL certificate from public certificate logs (crt.sh), matching the keywords in `collector/config.json`
  2. checks each domain for Shopify (`/meta.json`, page source)
  3. collects store name, country/city, currency, product count, price range, domain registration date (RDAP), first-product date, theme, apps, pixels, payment tools, emails and social links
  4. tags the gaps you can pitch (free theme, no reviews app, no email capture, no pixel, few products, pre-launch)
  5. saves new stores to `data/stores/YYYY-MM.json` and commits them, so the database keeps growing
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
- `platforms` – which platforms the collector keeps (remove any you don't want).
- `keywords` – more and more varied keywords means more stores found. Niche words (e.g. `skincare`, `petsupply`) give targeted leads; `%.store`, `%.shop` catch whole domain endings.
- `maxChecksPerRun` – domains checked per run (raise to find more, if runs finish under the time budget).
- `lookbackDays`, `concurrency`, `timeBudgetMinutes`, `lookupRegistrationDate`.

## Limits (honest)
- Shopify has no public list of new stores, so this uses the same public signals lead tools use. It won't catch stores that only use their free `.myshopify.com` address (no custom domain = no new certificate).
- crt.sh is free and sometimes overloaded; a run that gets nothing just tries again 6 hours later.
- Size is not unlimited: GitHub repos work best under ~1 GB and data files under 100 MB each. Monthly files keep this manageable for tens of thousands of stores a month. If it gets very large, move old months to another repo or a database such as Supabase.
- When contacting leads, follow anti-spam laws and Fiverr's Terms of Service.
