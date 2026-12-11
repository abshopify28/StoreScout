# StoreScout – New Store Finder

Finds newly launched Shopify (and other platform) stores every day and turns them into leads: platform, category, country, launch date, emails, **WhatsApp**, phone, socials, apps and the gaps you can pitch.

## What's in the project
| File | What it does |
|---|---|
| `index.html`, `style.css`, `script.js` | The website |
| `detect.js` | Rules that recognise platforms, categories, contacts (used by the site and the robot) |
| `account.js`, `config.js` | Accounts, free trial, upgrade screen, owner Admin panel |
| `supabase/setup.sql` | One-time database setup for accounts (paste into Supabase) |
| `collector/collect.mjs`, `collector/config.json` | The robot that collects new stores |
| `.github/workflows/collect.yml` | Runs the robot every 6 hours on GitHub |
| `api/fetch.js` | Fetch helper for Vercel |
| `functions/api/fetch.js` | Same fetch helper for Cloudflare Pages |
| `logo.png`, `favicon.*` | Logo and browser icon |

## Two modes
- **Open mode (no accounts):** `config.js` has no Supabase details. Anyone with the link can use everything. Stores are saved as public files in `data/stores`.
- **Members mode (accounts + paid access):** fill in Supabase in `config.js`. Visitors must create an account, get a **3-day free trial**, then need paid access. **The owner email always has full access, free.** Stores are saved in Supabase, where only members can read them.

## Turning on accounts (members mode)

### 1. Create the database (Supabase, free)
1. Go to **supabase.com** → sign up → **New project** (any name, choose a strong database password, region close to your users).
2. Open **SQL Editor** → **New query**.
3. Open `supabase/setup.sql`, change `YOUR-EMAIL@example.com` to **your** email, paste the whole file and click **Run**.
4. **Authentication → URL Configuration:** set **Site URL** to your website address (e.g. `https://storescout.pages.dev`) and add the same address under **Redirect URLs**.

### 2. Connect the website
1. Supabase → **Project Settings → API** (or **API Keys**).
2. Copy the **Project URL** and the **anon / publishable** key into `config.js` (`supabaseUrl`, `supabaseAnonKey`).
3. Also set in `config.js`: `price`, `pricePeriod`, `ownerTelegram` (your t.me link) or `ownerWhatsApp` (number, digits only, with country code), `bankDetails`.
4. Never put the **service_role / secret** key in `config.js`.

### 3. Connect the robot
1. GitHub repo → **Settings → Secrets and variables → Actions → New repository secret**:
   - `SUPABASE_URL` = your Project URL
   - `SUPABASE_SERVICE_KEY` = the **service_role / secret** key (this one stays secret on GitHub)
2. Replace `.github/workflows/collect.yml` with the new version (it passes these secrets to the robot).
3. **Actions → Collect new Shopify stores → Run workflow.** The first run moves your existing stores from the public `data/stores` files into Supabase and deletes those files.

### 4. Create your owner account
Open your site → **Create account** with the email you put in `setup.sql` → click the confirmation email → log in. You'll see **Owner** and an **Admin** button.

### Selling access (before Paystack)
Customers sign up → 3-day trial → upgrade screen tells them to pay by bank transfer / WhatsApp. When they pay, open **Admin**, find their email, click **+30 days** (or **+1 year**). Use the note box to record payments. **Remove** ends access.

## Card payments (Paystack, card only)
When `paystackPublicKey` is set in `config.js`, the upgrade screen shows only **Pay with card**. After a successful card payment, `functions/api/paystack-verify.js` checks it with Paystack (card only, correct amount, not reused) and unlocks the account for `PLAN_DAYS` days automatically. Each payment gives one period of access (customers pay again to renew).
1. Create a Paystack account and finish business verification to go live.
2. Paystack → **Settings → API Keys & Webhooks**: copy the **public key** into `config.js` (`paystackPublicKey`) and set `paystackAmount` / `paystackCurrency` / `price`.
3. Cloudflare Pages → your project → **Settings → Variables and Secrets** → add (as **Secret** where possible): `PAYSTACK_SECRET_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_KEY`, `PLAN_AMOUNT` (`2500` for $25.00), `PLAN_CURRENCY` (`USD`), `PLAN_DAYS` (`30`). Then redeploy.
4. Test with the `pk_test_` / `sk_test_` keys and a Paystack test card first, then switch to live keys.

## Hosting
Vercel's free (Hobby) plan is for **non-commercial** use only. For a paid app either:
- **Cloudflare Pages (free, commercial use allowed):** dash.cloudflare.com → Workers & Pages → Create → Pages → Connect to Git → pick StoreScout → Framework preset **None**, build command empty, output directory `/` → Deploy. The fetch helper in `functions/api/fetch.js` runs automatically.
- **Vercel Pro** (paid), keeping `api/fetch.js`.

## The robot (`collector/config.json`)
- `since` – only keep stores launched on or after this date (default 2026-12-01).
- `keywords` – `[]` = collect all stores; or a niche list like `["skincare", "pet"]`.
- `newlyRegistered`, `nrdDaysAgo`, `dnsConcurrency`, `dnsMinutes` – daily newly-registered-domains list + DNS check for Shopify.
- `platforms` – which platforms to keep.
- `maxChecksPerRun`, `concurrency`, `lookbackDays`, `certLogMinutes`, `timeBudgetMinutes`, `lookupRegistrationDate`.

## Limits (honest)
- Shopify has no public list of new stores; this uses public signals (new domains, DNS, SSL certificates). Stores on a free `.myshopify.com` address only are not found.
- WhatsApp numbers come from WhatsApp links on the store; otherwise an international phone number is shown as "may be on WhatsApp".
- Supabase free plan: 500 MB database (hundreds of thousands of stores). Free projects pause after a week with no visits; the robot's saves normally keep it active.
- GitHub pauses scheduled workflows after 60 days with no repo activity. If GitHub emails you, open Actions and click Enable.
- Older versions of the public store files stay in the repo's history. If that matters, make a fresh repo after switching to members mode.
- When contacting leads, follow anti-spam laws and Fiverr's Terms of Service.


### Cloudflare Workers (newer dashboard)
If Cloudflare only offers Workers: Create application → From Git repository → pick the repo. Leave the build command empty; the deploy command `npx wrangler deploy` uses `wrangler.jsonc` + `worker.js` (website files + `/api/fetch` + `/api/paystack-verify`). Files in `.assetsignore` are not published. Add the Paystack/Supabase variables under the Worker's Settings → Variables and Secrets.

### Trial limits and platforms
Run `supabase/update-trial-limits.sql` once in Supabase. Free trial = 15 new leads per day for 3 days (45 total); paid members see every lead one launch date at a time; only the owner gets "All dates". Collected platforms: Shopify, WordPress (WooCommerce stores), Magento, Ecwid, Wix. Others show "Coming soon" (`livePlatforms` in config.js and `platforms` in collector/config.json).
