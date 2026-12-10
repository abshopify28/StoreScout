// StoreScout collector — runs on GitHub Actions (Node 20+, no dependencies).
// Finds newly certified domains, detects their platform (Shopify, WooCommerce, Wix…),
// enriches them and saves them into data/stores/YYYY-MM.json + data/index.json.

import fs from 'node:fs/promises';
import path from 'node:path';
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
const KEEP = new Set(config.platforms || D.platforms.filter((p) => p !== 'Other'));
const started = Date.now();
const deadline = started + (config.timeBudgetMinutes || 40) * 60000;
const outOfTime = () => Date.now() > deadline;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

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
    if (!json) return { ok: res.ok, status: res.status, text };
    try { return JSON.parse(text); } catch { return null; }
  } catch {
    return json ? null : { ok: false, status: 0, text: '' };
  } finally { clearTimeout(t); }
}

function normalizeDomain(input) {
  let d = String(input || '').trim().toLowerCase();
  d = d.replace(/^https?:\/\//, '').replace(/^\*\./, '').replace(/^www\./, '').split(/[/?#\s]/)[0].replace(/:\d+$/, '');
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? d : '';
}

function registrable(domain) {
  const p = domain.split('.');
  const threePart = p.length >= 3 && p[p.length - 1].length === 2 && /^(co|com|org|net|gov|ac|edu|eu)$/.test(p[p.length - 2]);
  return p.slice(threePart ? -3 : -2).join('.');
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
        if (!found.has(d)) added++;
        if (!found.has(d) || ts < found.get(d)) found.set(d, ts);
      }
    }
    console.log(`  "${kw}": +${added} candidates (total ${found.size})`);
  }
  return [...found.entries()].sort((a, b) => b[1] - a[1]).map(([domain, certSeen]) => ({ domain, certSeen }));
}

/* ---------------- store check ---------------- */

async function check(domain, certSeen) {
  const base = `https://${domain}`;
  const [meta, home] = await Promise.all([get(`${base}/meta.json`, { json: true }), get(`${base}/`)]);
  if (!home.text) return 'unreachable';   // try again next run

  const l = D.analyzeHome(domain, home.text, meta);
  if (!KEEP.has(l.platform)) return null;
  Object.assign(l, { certSeen, firstSeen: Date.now(), checkedAt: Date.now() });

  if (l.platform === 'Shopify' && !l.password) {
    D.applyProducts(l, await get(`${base}/products.json?limit=250`, { json: true }));
  }

  if (!l.emails.length) {
    for (const p of D.CONTACT_PATHS[l.platform] || D.CONTACT_PATHS.default) {
      const r = await get(base + p);
      if (r.ok && r.text) {
        l.emails = D.extractEmails(r.text);
        if (!Object.keys(l.socials).length) l.socials = D.extractSocials(r.text);
      }
      if (l.emails.length) break;
    }
  }

  if (config.lookupRegistrationDate) {
    l.registered = D.rdapRegistration(await get(`https://rdap.org/domain/${registrable(domain)}`, { json: true }));
  }
  l.gaps = D.findGaps(l);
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
console.log(`Database: ${index.total} stores, ${checked.size} other domains remembered`);
console.log(`Keeping platforms: ${[...KEEP].join(', ')}`);

console.log('Discovering new domains from certificate logs…');
const candidates = (await discover(known)).slice(0, config.maxChecksPerRun || 1500);
console.log(`Checking ${candidates.length} candidates…`);

const hits = [];
let done = 0;
await pool(candidates, config.concurrency || 12, async ({ domain, certSeen }) => {
  try {
    const l = await check(domain, certSeen);
    if (l === 'unreachable') { /* not remembered, retried next run */ }
    else if (l) { hits.push(l); console.log(`  ✓ ${domain} · ${l.platform} · ${l.category}${l.password ? ' (pre-launch)' : ''}`); }
    else checked.add(domain);
  } catch (e) { console.log(`  ! ${domain}: ${e.message}`); }
  if (++done % 100 === 0) console.log(`  …${done}/${candidates.length}`);
});

const byMonth = {};
for (const l of hits) (byMonth[new Date(l.firstSeen).toISOString().slice(0, 7)] ||= []).push(l);
for (const [month, list] of Object.entries(byMonth)) {
  const file = path.join(STORES_DIR, `${month}.json`);
  const merged = [...list, ...(await readJSON(file, []))];
  await fs.writeFile(file, JSON.stringify(merged));
  index.months[month] = merged.length;
}

const platformCount = {};
for (const l of hits) platformCount[l.platform] = (platformCount[l.platform] || 0) + 1;
index.total = Object.values(index.months).reduce((a, b) => a + b, 0);
index.updatedAt = Date.now();
index.lastRun = { found: hits.length, checked: done, platforms: platformCount, seconds: Math.round((Date.now() - started) / 1000) };
await fs.writeFile(INDEX_FILE, JSON.stringify(index, null, 2));
await fs.writeFile(CHECKED_FILE, JSON.stringify([...checked].slice(-300000)));

console.log(`Done: ${hits.length} new stores (${index.total} total) in ${index.lastRun.seconds}s`, platformCount);
