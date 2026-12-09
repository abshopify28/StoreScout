// StoreScout collector — runs on GitHub Actions (Node 20+, no dependencies).
// Finds newly certified domains, keeps the Shopify ones, enriches them and
// saves them into data/stores/YYYY-MM.json (one file per month) + data/index.json.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const STORES_DIR = path.join(DATA, 'stores');
const CHECKED_FILE = path.join(DATA, 'checked.json');
const INDEX_FILE = path.join(DATA, 'index.json');
const DAY = 86400000;

const config = JSON.parse(await fs.readFile(path.join(ROOT, 'collector', 'config.json'), 'utf8'));
const started = Date.now();
const deadline = started + (config.timeBudgetMinutes || 40) * 60000;
const outOfTime = () => Date.now() > deadline;
const UA = 'Mozilla/5.0 (compatible; StoreScoutBot/1.0; +https://github.com)';

/* ---------------- signatures ---------------- */

const FREE_THEMES = ['dawn', 'refresh', 'sense', 'craft', 'studio', 'taste', 'crave', 'origin', 'colorblock',
  'ride', 'spotlight', 'publisher', 'trade', 'debut', 'brooklyn', 'minimal', 'simple', 'narrative', 'supply',
  'venture', 'boundless', 'express', 'horizon', 'tinker', 'heritage', 'atelier', 'pitch', 'savor', 'fabric',
  'dwell', 'vessel'];

const APP_SIGNATURES = [
  ['Klaviyo', /klaviyo\.com/i, 'email'], ['Omnisend', /omnisend\.com|omnisnippet/i, 'email'],
  ['Privy', /privy\.com/i, 'email'], ['Mailchimp', /chimpstatic\.com|list-manage\.com/i, 'email'],
  ['Shopify Forms', /shopify-forms|forms\.shopifyapps\.com/i, 'email'],
  ['Judge.me', /judge\.me|judgeme/i, 'reviews'], ['Loox', /loox\.io/i, 'reviews'],
  ['Yotpo', /yotpo\.com/i, 'reviews'], ['Okendo', /okendo\.io/i, 'reviews'], ['Stamped', /stamped\.io/i, 'reviews'],
  ['Gorgias', /gorgias\.chat|gorgias\.io/i, 'chat'], ['Tidio', /tidio\.co/i, 'chat'],
  ['Shopify Inbox', /shopify-chat|inbox\.shopify/i, 'chat'],
  ['ReCharge', /rechargecdn|rechargepayments/i, 'subscriptions'],
  ['PageFly', /pagefly/i, 'builder'], ['GemPages', /gempages/i, 'builder'],
  ['Shogun', /getshogun|shogun-frontend/i, 'builder'], ['Replo', /replo\.app/i, 'builder'],
  ['Meta Pixel', /connect\.facebook\.net|fbq\(/i, 'tracking'],
  ['Google Analytics/GTM', /googletagmanager\.com|google-analytics\.com/i, 'tracking'],
  ['TikTok Pixel', /analytics\.tiktok\.com/i, 'tracking'],
  ['PayPal', /paypal\.com\/sdk|paypalobjects/i, 'payments'], ['Klarna', /klarna/i, 'payments'],
  ['Afterpay', /afterpay|clearpay/i, 'payments'], ['Shop Pay', /shop-pay|shopify-payment-button/i, 'payments'],
];

const SOCIAL_PATTERNS = {
  Instagram: /https?:\/\/(?:www\.)?instagram\.com\/(?!p\/|reel\/|explore\/|shopify\b)[A-Za-z0-9_.]{2,}/gi,
  Facebook: /https?:\/\/(?:www\.|m\.)?facebook\.com\/(?!sharer|share|dialog|plugins|tr\b|shopify\b)[A-Za-z0-9_.-]{2,}/gi,
  TikTok: /https?:\/\/(?:www\.)?tiktok\.com\/@[A-Za-z0-9_.]{2,}/gi,
  X: /https?:\/\/(?:www\.)?(?:twitter|x)\.com\/(?!intent|share|home|shopify\b)[A-Za-z0-9_]{2,}/gi,
  Pinterest: /https?:\/\/(?:www\.)?pinterest\.[a-z.]+\/(?!pin\/)[A-Za-z0-9_]{2,}/gi,
  YouTube: /https?:\/\/(?:www\.)?youtube\.com\/(?:@|c\/|channel\/|user\/)[A-Za-z0-9_-]{2,}/gi,
};

const JUNK_PREFIX = /^(mail|webmail|cpanel|cpcalendars|cpcontacts|webdisk|whm|autodiscover|autoconfig|ftp|smtp|imap|pop|ns\d*|mx\d*|api|cdn|dev|staging|test|admin|portal|vpn|remote|owa|email|status|docs|blog|app|link|links|click|track|go|m)\./i;
const JUNK_SUFFIX = /\.(myshopify\.com|shopify\.com|amazonaws\.com|cloudfront\.net|azurewebsites\.net|herokuapp\.com|vercel\.app|netlify\.app|github\.io|wixsite\.com|wordpress\.com|squarespace\.com|local|internal|lan)$/i;

/* ---------------- helpers ---------------- */

async function readJSON(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}

async function get(url, { timeout = 15000, json = false } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'user-agent': UA, accept: json ? 'application/json' : 'text/html,*/*' } });
    const text = await res.text();
    if (!json) return { ok: res.ok, status: res.status, text, finalUrl: res.url };
    try { return JSON.parse(text); } catch { return null; }
  } catch {
    return json ? null : { ok: false, status: 0, text: '', finalUrl: url };
  } finally { clearTimeout(t); }
}

function normalizeDomain(input) {
  let d = String(input || '').trim().toLowerCase();
  d = d.replace(/^https?:\/\//, '').replace(/^\*\./, '').replace(/^www\./, '').split(/[/?#\s]/)[0].replace(/:\d+$/, '');
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? d : '';
}

function decode(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).trim();
}

const meta = (html, prop) => {
  const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)`, 'i'));
  return m ? decode(m[1]) : '';
};
const title = (html) => {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decode(m[1]).split(/\s[|–-]\s/)[0] : '';
};

function emails(html) {
  const text = html.replace(/&#64;|&commat;|\[at\]|\(at\)/gi, '@');
  const found = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}/gi) || [];
  const bad = /\.(png|jpe?g|gif|webp|svg|css|js)$|@(sentry|example\.|domain\.|email\.|yourdomain|yourstore|shopify\.com|wixpress)|^(u00|x22)/i;
  return [...new Set(found.map((e) => e.toLowerCase()))].filter((e) => !bad.test(e)).slice(0, 5);
}

function socials(html) {
  const out = {};
  for (const [name, re] of Object.entries(SOCIAL_PATTERNS)) {
    const m = html.match(re);
    if (m) out[name] = m[0].replace(/[.,]$/, '');
  }
  return out;
}

function theme(html) {
  const b = html.match(/Shopify\.theme\s*=\s*(\{[\s\S]*?\});/);
  if (!b) return '';
  const s = b[1].match(/"schema_name"\s*:\s*"([^"]+)"/);
  const n = b[1].match(/"name"\s*:\s*"([^"]+)"/);
  return (s && s[1]) || (n && n[1]) || '';
}

function gapsFor(l) {
  if (l.password) return ['Not live yet'];
  const cats = new Set(l.apps.map((a) => a.cat));
  const g = [];
  if (FREE_THEMES.includes((l.theme || '').toLowerCase())) g.push('Free theme');
  if (!cats.has('reviews')) g.push('No reviews app');
  if (!cats.has('email')) g.push('No email capture');
  if (!cats.has('tracking')) g.push('No pixel/analytics');
  if (l.products != null && l.products < 10) g.push('Few products');
  return g;
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length && !outOfTime()) await fn(items[i++]);
  }));
}

/* ---------------- discovery ---------------- */

async function crtsh(keyword) {
  const q = keyword.includes('%') ? keyword : `%${keyword}%`;
  const url = `https://crt.sh/?q=${encodeURIComponent(q)}&output=json&exclude=expired&deduplicate=Y`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const data = await get(url, { timeout: 120000, json: true });
    if (Array.isArray(data)) return data;
    await new Promise((r) => setTimeout(r, 5000 * attempt));
  }
  return null;
}

async function discover(known) {
  const since = Date.now() - (config.lookbackDays || 2) * DAY;
  const found = new Map();
  for (const kw of config.keywords) {
    if (outOfTime()) break;
    const data = await crtsh(kw);
    if (!data) { console.log(`  ! crt.sh failed for "${kw}"`); continue; }
    let added = 0;
    for (const e of data) {
      const ts = Date.parse(String(e.entry_timestamp || e.not_before || '').replace(/Z?$/, 'Z'));
      if (!ts || ts < since) continue;
      for (const raw of String(e.name_value || '').split('\n')) {
        const clean = raw.replace(/^\*\./, '');
        if (JUNK_PREFIX.test(clean)) continue;
        const d = normalizeDomain(clean);
        if (!d || JUNK_SUFFIX.test(d) || known.has(d)) continue;
        if (!found.has(d) || ts < found.get(d)) { if (!found.has(d)) added++; found.set(d, ts); }
      }
    }
    console.log(`  "${kw}": +${added} candidates (total ${found.size})`);
  }
  return [...found.entries()].sort((a, b) => b[1] - a[1]).map(([domain, certSeen]) => ({ domain, certSeen }));
}

/* ---------------- registration date (RDAP) ---------------- */

async function registrationDate(domain) {
  const parts = domain.split('.');
  // try the registrable domain (last 2 labels, or 3 for things like co.uk)
  const tries = [parts.slice(-2).join('.'), parts.slice(-3).join('.')].filter((d, i, a) => d.includes('.') && a.indexOf(d) === i);
  for (const d of tries) {
    const r = await get(`https://rdap.org/domain/${d}`, { timeout: 15000, json: true });
    const ev = r && Array.isArray(r.events) && r.events.find((e) => e.eventAction === 'registration');
    if (ev && ev.eventDate) return Date.parse(ev.eventDate) || null;
  }
  return null;
}

/* ---------------- store check ---------------- */

async function check(domain, certSeen) {
  const base = `https://${domain}`;
  const [m, home] = await Promise.all([get(`${base}/meta.json`, { json: true }), get(`${base}/`)]);
  const html = home.text || '';
  const isShopify = (m && m.myshopify_domain) || /cdn\.shopify\.com|Shopify\.shop\s*=|shopify-section/i.test(html);
  if (!isShopify) return null;

  const l = {
    domain, url: base, certSeen, firstSeen: Date.now(), checkedAt: Date.now(),
    isShopify: true, password: /template-password|password-page|action=["']\/password["']/i.test(html),
    name: (m && m.name) || meta(html, 'og:site_name') || title(html) || domain,
    myshopify: (m && m.myshopify_domain) || (html.match(/Shopify\.shop\s*=\s*["']([a-z0-9-]+\.myshopify\.com)/i) || [])[1] || '',
    country: (m && m.country) || (html.match(/Shopify\.country\s*=\s*"([A-Z]{2})"/) || [])[1] || '',
    city: (m && m.city) || '',
    currency: (m && m.currency) || (html.match(/Shopify\.currency\s*=\s*\{\s*"active"\s*:\s*"([A-Z]{3})"/) || [])[1] || '',
    description: meta(html, 'description').slice(0, 200),
    products: m && Number.isFinite(m.published_products_count) ? m.published_products_count : null,
    priceMin: null, priceMax: null, estLaunch: null, lastProduct: null, registered: null,
    theme: theme(html),
    apps: APP_SIGNATURES.filter(([, re]) => re.test(html)).map(([name, , cat]) => ({ name, cat })),
    socials: socials(html), emails: emails(html), gaps: [],
  };

  if (!l.password) {
    const pj = await get(`${base}/products.json?limit=250`, { json: true });
    if (pj && Array.isArray(pj.products)) {
      if (l.products == null) l.products = pj.products.length;
      const created = pj.products.map((p) => Date.parse(p.created_at)).filter(Boolean);
      const published = pj.products.map((p) => Date.parse(p.published_at)).filter(Boolean);
      const prices = pj.products.flatMap((p) => (p.variants || []).map((v) => parseFloat(v.price))).filter((n) => n > 0);
      if (created.length) l.estLaunch = Math.min(...created);
      if (published.length) l.lastProduct = Math.max(...published);
      if (prices.length) { l.priceMin = Math.min(...prices); l.priceMax = Math.max(...prices); }
    }
  }

  if (!l.emails.length) {
    for (const p of ['/pages/contact', '/policies/contact-information', '/policies/privacy-policy']) {
      const r = await get(base + p);
      if (r.text) {
        l.emails = emails(r.text);
        if (!Object.keys(l.socials).length) l.socials = socials(r.text);
      }
      if (l.emails.length) break;
    }
  }

  if (config.lookupRegistrationDate) l.registered = await registrationDate(domain);
  l.gaps = gapsFor(l);
  return l;
}

/* ---------------- main ---------------- */

await fs.mkdir(STORES_DIR, { recursive: true });

const index = await readJSON(INDEX_FILE, { updatedAt: null, total: 0, months: {} });
const checked = new Set(await readJSON(CHECKED_FILE, []));
const known = new Set(checked);
for (const month of Object.keys(index.months)) {
  for (const s of await readJSON(path.join(STORES_DIR, `${month}.json`), [])) known.add(s.domain);
}
console.log(`Database: ${index.total} stores, ${checked.size} non-Shopify domains remembered`);

console.log('Discovering new domains from certificate logs…');
const candidates = (await discover(known)).slice(0, config.maxChecksPerRun || 1500);
console.log(`Checking ${candidates.length} candidates…`);

const hits = [];
let done = 0;
await pool(candidates, config.concurrency || 12, async ({ domain, certSeen }) => {
  try {
    const l = await check(domain, certSeen);
    if (l) { hits.push(l); console.log(`  ✓ ${domain}${l.password ? ' (pre-launch)' : ''}`); }
    else checked.add(domain);
  } catch (e) { console.log(`  ! ${domain}: ${e.message}`); }
  if (++done % 100 === 0) console.log(`  …${done}/${candidates.length}`);
});

// group new stores by month first seen and append
const byMonth = {};
for (const l of hits) (byMonth[new Date(l.firstSeen).toISOString().slice(0, 7)] ||= []).push(l);
for (const [month, list] of Object.entries(byMonth)) {
  const file = path.join(STORES_DIR, `${month}.json`);
  const existing = await readJSON(file, []);
  const merged = [...list, ...existing];
  await fs.writeFile(file, JSON.stringify(merged));
  index.months[month] = merged.length;
}

index.total = Object.values(index.months).reduce((a, b) => a + b, 0);
index.updatedAt = Date.now();
index.lastRun = { found: hits.length, checked: done, seconds: Math.round((Date.now() - started) / 1000) };
await fs.writeFile(INDEX_FILE, JSON.stringify(index, null, 2));
await fs.writeFile(CHECKED_FILE, JSON.stringify([...checked].slice(-300000)));

console.log(`Done: ${hits.length} new Shopify stores (${index.total} total) in ${index.lastRun.seconds}s`);
