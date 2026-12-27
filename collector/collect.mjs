// StoreScout collector — runs on GitHub Actions (Node 20+, no dependencies).
//
// Goal: collect EVERY newly launched store (from config.since onwards), forever.
// Sources:
//   1. Daily list of newly registered domains (whoisds.com free list)  -> DNS screen for Shopify
//   2. Certificate transparency logs (crt.sh), broad + niche keywords  -> full platform check
// DNS screen: a Shopify custom domain points to Shopify's servers (23.227.38.x or a
// *.myshopify.com CNAME), so tens of thousands of domains can be screened cheaply
// and only real Shopify stores get the slower page check.
//
// Output: data/stores/YYYY-MM-DD.json (one file per day) + data/index.json

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const D = require(path.join(ROOT, 'detect.js'));   // same rules the website uses

const DATA = path.join(ROOT, 'data');
const STORES_DIR = path.join(DATA, 'stores');
const CHECKED_FILE = path.join(DATA, 'checked.json');
const INDEX_FILE = path.join(DATA, 'index.json');
const DAY = 86400000;

const config = JSON.parse(await fs.readFile(path.join(ROOT, 'collector', 'config.json'), 'utf8'));
const SINCE = Date.parse(config.since || '2026-12-01T00:00:00Z');
const KEEP = new Set(config.platforms || D.platforms.filter((p) => p !== 'Other'));
const started = Date.now();
const deadline = started + (config.timeBudgetMinutes || 50) * 60000;
const outOfTime = () => Date.now() > deadline;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// Broad words used when gathering "all" stores from certificate logs
const BROAD_KEYWORDS = [
  'shop', 'store', 'boutique', 'official', 'brand', 'mart', 'market', 'online', 'outlet', 'goods', 'supply',
  'collection', 'studio', 'co', 'hub', 'world', 'house', 'lab', 'club', 'deals', 'wear', 'style', 'beauty',
  'skin', 'glow', 'hair', 'jewel', 'fashion', 'apparel', 'pet', 'home', 'decor', 'kitchen', 'fit', 'health',
  'baby', 'kids', 'toy', 'gadget', 'tech', 'gift', 'craft', 'art', 'organic', 'naturals', 'essentials',
  '%.shop', '%.store', '%.boutique',
];

const JUNK_PREFIX = /^(mail|webmail|cpanel|cpcalendars|cpcontacts|webdisk|whm|autodiscover|autoconfig|ftp|smtp|imap|pop|ns\d*|mx\d*|api|cdn|dev|staging|test|admin|portal|vpn|remote|owa|email|status|docs|blog|app|link|links|click|track|go|m)\./i;
const JUNK_SUFFIX = /\.(myshopify\.com|shopify\.com|amazonaws\.com|cloudfront\.net|azurewebsites\.net|herokuapp\.com|vercel\.app|netlify\.app|github\.io|wixsite\.com|wordpress\.com|squarespace\.com|local|internal|lan)$/i;

/* ---------------- helpers ---------------- */

async function readJSON(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}

async function get(url, { timeout = 15000, json = false, binary = false } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'user-agent': UA, accept: json ? 'application/json' : 'text/html,*/*' } });
    if (binary) return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
    const text = await res.text();
    if (!json) return { ok: res.ok, status: res.status, text };
    try { return JSON.parse(text); } catch { return null; }
  } catch {
    return json || binary ? null : { ok: false, status: 0, text: '' };
  } finally { clearTimeout(t); }
}

function normalizeDomain(input) {
  let d = String(input || '').trim().toLowerCase();
  d = d.replace(/^https?:\/\//, '').replace(/^\*\./, '').replace(/^www\./, '').split(/[/?#\s,]/)[0].replace(/:\d+$/, '');
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? d : '';
}

function registrable(domain) {
  const p = domain.split('.');
  const threePart = p.length >= 3 && p[p.length - 1].length === 2 && /^(co|com|org|net|gov|ac|edu|eu)$/.test(p[p.length - 2]);
  return p.slice(threePart ? -3 : -2).join('.');
}

async function pool(items, n, fn, until = outOfTime) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length && !until()) await fn(items[i++]);
  }));
}

const dayKey = (ts) => new Date(ts).toISOString().slice(0, 10);

/* ---------------- source 1: newly registered domains ---------------- */

async function nrdList(daysAgo) {
  const date = dayKey(Date.now() - daysAgo * DAY);
  if (Date.parse(date) < SINCE - 30 * DAY) return [];
  const name = `${date}.zip`;
  const urls = [
    `https://whoisds.com/whois-database/newly-registered-domains/${Buffer.from(name).toString('base64')}/nrd`,
    `https://whoisds.com/whois-database/newly-registered-domains/${name}/nrd`,
  ];
  for (const url of urls) {
    const buf = await get(url, { timeout: 60000, binary: true });
    if (!buf || buf.length < 100 || buf[0] !== 0x50 || buf[1] !== 0x4b) continue; // not a zip
    const tmp = path.join(os.tmpdir(), `nrd-${date}.zip`);
    await fs.writeFile(tmp, buf);
    try {
      const text = execFileSync('unzip', ['-p', tmp], { maxBuffer: 512 * 1024 * 1024 }).toString('utf8');
      return text.split(/\r?\n/).map(normalizeDomain).filter(Boolean);
    } catch (e) {
      console.log(`  ! could not unzip list for ${date}: ${e.message}`);
    }
  }
  console.log(`  ! no newly-registered list for ${date}`);
  return [];
}

/* ---------------- DNS screen for Shopify ---------------- */

const resolver = new dns.promises.Resolver({ timeout: 3000, tries: 1 });
resolver.setServers(config.dnsServers || ['1.1.1.1', '8.8.8.8', '9.9.9.9', '1.0.0.1']);
const isShopifyIp = (ip) => ip.startsWith('23.227.38.');
const isShopifyCname = (c) => /(^|\.)(myshopify\.com|shopify\.com)\.?$/i.test(c);
const isWixIp = (ip) => ip.startsWith('185.230.63.') || ip === '23.236.62.147';
const isWixCname = (c) => /(^|\.)wixdns\.net\.?$/i.test(c);
// Words that suggest a shop; used to pick other new domains (WordPress, Magento, Ecwid...) worth a full check.
const SHOPPY = new RegExp(BROAD_KEYWORDS.filter((k) => !k.startsWith('%') && k.length >= 4).concat(['shop', 'store']).join('|'), 'i');

// 'shopify' / 'wix' = hosted by that platform (known from DNS).
// 'maybe' = live domain with a shop-like name; Ecwid, WordPress and Magento have no DNS fingerprint, so these need a page check.
async function dnsKind(domain) {
  let a = [];
  try { a = await resolver.resolve4(domain); } catch { /* no A record: try www */ }
  if (a.some(isShopifyIp)) return 'shopify';
  if (a.some(isWixIp)) return 'wix';
  if (a.length) return SHOPPY.test(domain) ? 'maybe' : null;   // points elsewhere
  try {
    const c = await resolver.resolveCname(`www.${domain}`);
    if (c.some(isShopifyCname)) return 'shopify';
    if (c.some(isWixCname)) return 'wix';
    if (c.length && SHOPPY.test(domain)) return 'maybe';
  } catch { /* ignore */ }
  return null;
}

/* ---------------- source 2: certificate logs ---------------- */

async function crtsh(keyword) {
  const q = keyword.includes('%') ? keyword : `%${keyword}%`;
  const url = `https://crt.sh/?q=${encodeURIComponent(q)}&output=json&exclude=expired&deduplicate=Y`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const data = await get(url, { timeout: 120000, json: true });
    if (Array.isArray(data)) return data;
    await new Promise((r) => setTimeout(r, 5000 * attempt));
  }
  return null;
}

async function fromCertLogs(known, keywords) {
  const since = Math.max(SINCE, Date.now() - (config.lookbackDays || 2) * DAY);
  const found = new Map();
  const phaseEnd = Date.now() + (config.certLogMinutes || 15) * 60000;
  for (const kw of keywords) {
    if (Date.now() > phaseEnd || outOfTime()) { console.log('  (cert-log time budget used)'); break; }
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
        if (!found.has(d)) added++;
        if (!found.has(d) || ts < found.get(d)) found.set(d, ts);
      }
    }
    console.log(`  "${kw}": +${added} (total ${found.size})`);
  }
  return found;
}

/* ---------------- full store check ---------------- */

const WIX_SHOP = /wixstores|wix-ecommerce|ecom\.wix|wixapps\.net\/(?:stores|ecom)|add to cart|\bcart\b|\bshop\b|\bstore\b|products?\b/i;

async function check(domain, certSeen) {
  const base = `https://${domain}`;
  const [meta, home] = await Promise.all([get(`${base}/meta.json`, { json: true }), get(`${base}/`)]);
  if (!home.text) return 'unreachable';

  const l = D.analyzeHome(domain, home.text, meta);
  if (l.platform === 'WooCommerce') { l.platform = 'WordPress'; l.woocommerce = true; }  // a WordPress store
  else if (l.platform === 'WordPress') return null;                                      // plain WordPress site, not a store
  if (!KEEP.has(l.platform)) return null;
  if (l.platform === 'Wix' && !WIX_SHOP.test(home.text)) return null;                   // Wix site that is not selling anything
  Object.assign(l, { certSeen: certSeen || null, firstSeen: Date.now(), checkedAt: Date.now() });

  if (l.platform === 'Shopify' && !l.password) {
    D.applyProducts(l, await get(`${base}/products.json?limit=250`, { json: true }));
  }
  if (!l.emails.length || !l.whatsapp) {
    for (const p of D.CONTACT_PATHS[l.platform] || D.CONTACT_PATHS.default) {
      const r = await get(base + p);
      if (r.ok && r.text) D.applyContacts(l, r.text);
      if (l.emails.length && l.whatsapp) break;
    }
  }
  if (config.lookupRegistrationDate) {
    l.registered = D.rdapRegistration(await get(`https://rdap.org/domain/${registrable(domain)}`, { json: true }));
  }

  const launch = D.launchInfo(l);
  l.launched = launch.ts;
  if (l.launched && l.launched < SINCE) return 'old';   // launched before config.since
  l.gaps = D.findGaps(l);
  return l;
}

/* ---------------- Supabase (protected database) ----------------
   When the SUPABASE_URL and SUPABASE_SERVICE_KEY secrets are set, stores are saved
   to Supabase, where only signed-in members can read them. Otherwise they are saved
   as public JSON files in data/stores (the original free mode). */

const SB_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
const SB_KEY = (process.env.SUPABASE_SERVICE_KEY || '').trim();
const useSupabase = Boolean(SB_URL && SB_KEY);
// New sb_secret_ keys go in the apikey header only; legacy JWT keys (eyJ...) also need Authorization.
const sbHeaders = { apikey: SB_KEY, 'Content-Type': 'application/json', ...(SB_KEY.startsWith('eyJ') ? { Authorization: `Bearer ${SB_KEY}` } : {}) };

async function sbKnownDomains() {
  const out = new Set();
  for (let from = 0; ; from += 1000) {
    const res = await fetch(`${SB_URL}/rest/v1/stores?select=domain&order=domain`, {
      headers: { ...sbHeaders, Range: `${from}-${from + 999}`, 'Range-Unit': 'items' },
    });
    if (!res.ok) throw new Error(`Supabase read failed: ${res.status} ${await res.text()}`);
    const rows = await res.json();
    rows.forEach((r) => out.add(r.domain));
    if (rows.length < 1000) break;
  }
  return out;
}

// Make text safe for Supabase: remove half-cut emojis (lone surrogates), null bytes and
// other control characters, and turn NaN/Infinity into null.
const BAD_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const cleanStr = (s) => s.replace(BAD_CHARS, '');
const clean = (obj) => JSON.parse(JSON.stringify(obj, (k, v) => {
  if (typeof v === 'string') return cleanStr(v);
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  return v;
}));
const isoOrNull = (v) => { const d = new Date(v); return v && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };

const toRow = (l) => {
  const c = clean(l);
  return {
    domain: String(c.domain).toLowerCase(),
    data: c,
    platform: c.platform || null,
    category: c.category || null,
    country: c.country || null,
    launched: isoOrNull(c.launched),
    first_seen: isoOrNull(c.firstSeen) || new Date().toISOString(),
  };
};

async function sbPost(rows) {
  const res = await fetch(`${SB_URL}/rest/v1/stores?on_conflict=domain`, {
    method: 'POST',
    headers: { ...sbHeaders, Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify(rows),
  });
  return res.ok ? null : `${res.status} ${await res.text()}`;
}

// Saves in batches. If a batch is refused, it is split in half until the bad store is
// found; that one store is skipped (and logged) so the rest are still saved.
async function sbSave(list) {
  const seen = new Set();
  const rows = [];
  for (const l of list) {
    try {
      const r = toRow(l);
      if (!r.domain || seen.has(r.domain)) continue; // no duplicates in one request
      seen.add(r.domain);
      rows.push(r);
    } catch (e) { console.log(`Skipped ${l && l.domain}: ${e.message}`); }
  }
  let saved = 0, skipped = 0;
  const auth = (err) => /^(401|403|404) /.test(err);
  async function save(batch) {
    const err = await sbPost(batch);
    if (!err) { saved += batch.length; return; }
    if (auth(err)) throw new Error(`Supabase save failed: ${err}`); // wrong key, permissions or missing table
    if (batch.length === 1) { skipped++; console.log(`Skipped ${batch[0].domain}: ${err.slice(0, 200)}`); return; }
    const mid = Math.ceil(batch.length / 2);
    await save(batch.slice(0, mid));
    await save(batch.slice(mid));
  }
  for (let i = 0; i < rows.length; i += 200) await save(rows.slice(i, i + 200));
  if (skipped) console.log(`Saved ${saved} stores, skipped ${skipped} that Supabase refused.`);
  return saved;
}

/* ---------------- main ---------------- */

await fs.mkdir(STORES_DIR, { recursive: true });

const index = await readJSON(INDEX_FILE, {});
index.files = Object.assign({}, index.months || {}, index.files || {}); // older versions used "months"
delete index.months;
const checked = new Set(await readJSON(CHECKED_FILE, []));
const known = new Set(checked);

if (useSupabase) {
  // one-time move: upload stores saved as public files, then delete the files
  const oldFiles = (await fs.readdir(STORES_DIR)).filter((f) => f.endsWith('.json'));
  if (oldFiles.length) {
    const old = [];
    for (const f of oldFiles) old.push(...(await readJSON(path.join(STORES_DIR, f), [])));
    console.log(`Moving ${old.length} stores from public files into Supabase…`);
    await sbSave(old.filter((l) => l && l.domain).map((l) => ({ ...l, launched: l.launched || D.launchInfo(l).ts })));
    for (const f of oldFiles) await fs.unlink(path.join(STORES_DIR, f));
    index.files = {};
  }
  const sbDomains = await sbKnownDomains();
  sbDomains.forEach((d) => known.add(d));
  index.dbCount = sbDomains.size;
  console.log(`Supabase database: ${sbDomains.size} stores · since ${dayKey(SINCE)}`);
} else {
  for (const key of Object.keys(index.files)) {
    for (const s of await readJSON(path.join(STORES_DIR, `${key}.json`), [])) known.add(s.domain);
  }
  console.log(`File database: ${Object.values(index.files).reduce((a, b) => a + b, 0)} stores · since ${dayKey(SINCE)}`);
}
console.log(`${checked.size} other domains remembered`);

const queue = new Map(); // domain -> certSeen (null for NRD)
// 1) newly registered domains -> DNS screen
if (config.newlyRegistered !== false) {
  const days = config.nrdDaysAgo || [1, 2, 4, 7, 14];
  const pending = new Set();
  for (const d of days) {
    const list = await nrdList(d);
    if (list.length) console.log(`Newly registered ${dayKey(Date.now() - d * DAY)}: ${list.length} domains`);
    for (const dom of list) if (!known.has(dom) && !JUNK_SUFFIX.test(dom)) pending.add(dom);
  }
  const dnsDeadline = Date.now() + (config.dnsMinutes || 15) * 60000;
  let screened = 0, shopify = 0, wix = 0;
  const maybe = [];
  await pool([...pending], config.dnsConcurrency || 150, async (dom) => {
    const kind = await dnsKind(dom);
    if (kind === 'shopify') { queue.set(dom, null); shopify++; }
    else if (kind === 'wix' && KEEP.has('Wix')) { queue.set(dom, null); wix++; }
    else if (kind === 'maybe') maybe.push(dom);
    if (++screened % 20000 === 0) console.log(`  DNS screened ${screened}/${pending.size} · ${shopify} Shopify · ${wix} Wix`);
  }, () => Date.now() > dnsDeadline || outOfTime());
  // A limited number of shop-like names, so Ecwid / WordPress / Magento stores can be found too
  const extra = maybe.slice(0, config.otherPlatformChecks ?? 1500);
  for (const dom of extra) if (!queue.has(dom)) queue.set(dom, null);
  console.log(`DNS screen: ${screened} domains checked, ${shopify} Shopify, ${wix} Wix, ${maybe.length} shop-like (checking ${extra.length})`);
}

// 2) certificate logs (niche keywords from config, or broad list for "all")
const niche = (config.keywords || []).filter(Boolean);
const keywords = niche.length ? niche : BROAD_KEYWORDS;
console.log(`Certificate logs (${niche.length ? 'niche' : 'all stores'}): ${keywords.length} searches`);
const certHits = await fromCertLogs(known, keywords);
for (const [dom, ts] of certHits) if (!queue.has(dom)) queue.set(dom, ts);

// Shopify DNS hits first, then certificate-log domains
const max = config.maxChecksPerRun || 4000;
const candidates = [...queue.entries()].map(([domain, certSeen]) => ({ domain, certSeen })).slice(0, max);
console.log(`Checking ${candidates.length} candidates (of ${queue.size})…`);

const hits = [];
let done = 0, old = 0;
await pool(candidates, config.concurrency || 20, async ({ domain, certSeen }) => {
  try {
    const l = await check(domain, certSeen);
    if (l === 'unreachable') { /* retried next run */ }
    else if (l === 'old') { old++; checked.add(domain); }
    else if (l) { hits.push(l); console.log(`  ✓ ${domain} · ${l.platform} · ${l.category}${l.password ? ' (pre-launch)' : ''}`); }
    else checked.add(domain);
  } catch (e) { console.log(`  ! ${domain}: ${e.message}`); }
  if (++done % 200 === 0) console.log(`  …${done}/${candidates.length}`);
});

// save
if (useSupabase) {
  await sbSave(hits);
} else {
  const byDay = {};
  for (const l of hits) (byDay[dayKey(l.firstSeen)] ||= []).push(l);
  for (const [key, list] of Object.entries(byDay)) {
    const file = path.join(STORES_DIR, `${key}.json`);
    const merged = [...list, ...(await readJSON(file, []))];
    await fs.writeFile(file, JSON.stringify(merged));
    index.files[key] = merged.length;
  }
}

const platformCount = {};
for (const l of hits) platformCount[l.platform] = (platformCount[l.platform] || 0) + 1;
index.since = dayKey(SINCE);
index.storage = useSupabase ? 'supabase' : 'files';
index.total = useSupabase ? index.dbCount + hits.length : Object.values(index.files).reduce((a, b) => a + b, 0);
index.updatedAt = Date.now();
index.lastRun = { found: hits.length, checked: done, skippedOld: old, platforms: platformCount, seconds: Math.round((Date.now() - started) / 1000) };
await fs.writeFile(INDEX_FILE, JSON.stringify(index, null, 2));
await fs.writeFile(CHECKED_FILE, JSON.stringify([...checked].slice(-300000)));

console.log(`Done: ${hits.length} new stores (${index.total} total) in ${index.lastRun.seconds}s`, platformCount);
