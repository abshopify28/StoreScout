'use strict';

/* =========================================================
   StoreScout – find newly launched Shopify stores
   Runs 100% in the browser (works on GitHub Pages).
   ========================================================= */

const LEADS_KEY = 'storescout_leads_v1';
const CHECKED_KEY = 'storescout_checked_v1';
const SETTINGS_KEY = 'storescout_settings_v1';
const DAY = 86400000;

const $ = (sel) => document.querySelector(sel);

/* ---------- Config ---------- */

const PROXIES = {
  corsproxy: (u) => `https://corsproxy.io/?url=${encodeURIComponent(u)}`,
  allorigins: (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
  codetabs: (u) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}`,
  none: (u) => u,
};

// Shopify's free themes (a store on one of these is often a good redesign/CRO pitch)
const FREE_THEMES = [
  'dawn', 'refresh', 'sense', 'craft', 'studio', 'taste', 'crave', 'origin', 'colorblock',
  'ride', 'spotlight', 'publisher', 'trade', 'debut', 'brooklyn', 'minimal', 'simple',
  'narrative', 'supply', 'venture', 'boundless', 'express', 'horizon', 'tinker', 'heritage',
  'atelier', 'pitch', 'savor', 'fabric', 'dwell', 'vessel',
];

// [App name, pattern in page HTML, category]
const APP_SIGNATURES = [
  ['Klaviyo', /klaviyo\.com/i, 'email'],
  ['Omnisend', /omnisend\.com|omnisnippet/i, 'email'],
  ['Privy', /privy\.com/i, 'email'],
  ['Mailchimp', /chimpstatic\.com|list-manage\.com/i, 'email'],
  ['Shopify Forms', /shopify-forms|forms\.shopifyapps\.com/i, 'email'],
  ['Judge.me', /judge\.me|judgeme/i, 'reviews'],
  ['Loox', /loox\.io/i, 'reviews'],
  ['Yotpo', /yotpo\.com/i, 'reviews'],
  ['Okendo', /okendo\.io/i, 'reviews'],
  ['Stamped', /stamped\.io/i, 'reviews'],
  ['Shopify Product Reviews', /productreviews\.shopifycdn\.com|spr-badge/i, 'reviews'],
  ['Gorgias', /gorgias\.chat|gorgias\.io/i, 'chat'],
  ['Tidio', /tidio\.co/i, 'chat'],
  ['Shopify Inbox', /shopify-chat|inbox\.shopify/i, 'chat'],
  ['ReCharge', /rechargecdn|rechargepayments/i, 'subscriptions'],
  ['PageFly', /pagefly/i, 'builder'],
  ['GemPages', /gempages/i, 'builder'],
  ['Shogun', /getshogun|shogun-frontend/i, 'builder'],
  ['Replo', /replo\.app/i, 'builder'],
  ['Meta Pixel', /connect\.facebook\.net|fbq\(/i, 'tracking'],
  ['Google Analytics/GTM', /googletagmanager\.com|google-analytics\.com/i, 'tracking'],
  ['TikTok Pixel', /analytics\.tiktok\.com/i, 'tracking'],
];

const SOCIAL_PATTERNS = {
  Instagram: /https?:\/\/(?:www\.)?instagram\.com\/(?!p\/|reel\/|explore\/|shopify\b)[A-Za-z0-9_.]{2,}/gi,
  Facebook: /https?:\/\/(?:www\.|m\.)?facebook\.com\/(?!sharer|share|dialog|plugins|tr\b|shopify\b)[A-Za-z0-9_.-]{2,}/gi,
  TikTok: /https?:\/\/(?:www\.)?tiktok\.com\/@[A-Za-z0-9_.]{2,}/gi,
  X: /https?:\/\/(?:www\.)?(?:twitter|x)\.com\/(?!intent|share|home|shopify\b)[A-Za-z0-9_]{2,}/gi,
  Pinterest: /https?:\/\/(?:www\.)?pinterest\.[a-z.]+\/(?!pin\/)[A-Za-z0-9_]{2,}/gi,
  YouTube: /https?:\/\/(?:www\.)?youtube\.com\/(?:@|c\/|channel\/|user\/)[A-Za-z0-9_-]{2,}/gi,
};

// Subdomains that show up in certificate logs but are never storefronts
const JUNK_PREFIX = /^(mail|webmail|cpanel|cpcalendars|cpcontacts|webdisk|whm|autodiscover|autoconfig|ftp|smtp|imap|pop|ns\d*|mx\d*|api|cdn|dev|staging|test|admin|portal|vpn|remote|owa|email|status|docs|blog)\./i;

/* ---------- State ---------- */

function loadJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { console.warn('Storage full or blocked', e); }
}

const settings = Object.assign(
  { proxy: 'corsproxy', customProxy: '', concurrency: 4, timeout: 20 },
  loadJSON(SETTINGS_KEY, {})
);
let leads = loadJSON(LEADS_KEY, {});                // stores you checked manually, keyed by domain
const checked = new Set(loadJSON(CHECKED_KEY, [])); // domains already checked and not Shopify
let dbLeads = {};                                   // stores from the auto-collected database (data/)
let dbIndex = null;
const statusMap = loadJSON('storescout_status_v1', {}); // your lead status per domain
const hidden = new Set(loadJSON('storescout_hidden_v1', []));
const saveStatus = () => saveJSON('storescout_status_v1', statusMap);
const saveHidden = () => saveJSON('storescout_hidden_v1', [...hidden]);

function allLeads() {
  const merged = Object.assign({}, dbLeads, leads);
  return Object.values(merged)
    .filter((l) => !hidden.has(l.domain))
    .map((l) => ({ ...l, leadStatus: statusMap[l.domain] || l.leadStatus || 'New' }));
}
let busy = false;
let stopRequested = false;

const saveLeads = () => saveJSON(LEADS_KEY, leads);
function markChecked(domain) {
  checked.add(domain);
  const arr = [...checked].slice(-20000); // keep storage small
  saveJSON(CHECKED_KEY, arr);
}

/* ---------- Networking ---------- */

function proxied(url) {
  if (settings.proxy === 'custom' && settings.customProxy.includes('{url}')) {
    return settings.customProxy.replace('{url}', encodeURIComponent(url));
  }
  return (PROXIES[settings.proxy] || PROXIES.corsproxy)(url);
}

async function fetchText(url, { timeout = settings.timeout * 1000, direct = false } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(direct ? url : proxied(url), { signal: ctrl.signal });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } catch (e) {
    return { ok: false, status: 0, text: '', error: e.name === 'AbortError' ? 'timeout' : e.message };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJSON(url, opts) {
  const r = await fetchText(url, opts);
  if (!r.text) return null;
  try { return JSON.parse(r.text); } catch { return null; }
}

/* ---------- Helpers ---------- */

function normalizeDomain(input) {
  let d = String(input || '').trim().toLowerCase();
  if (!d) return '';
  d = d.replace(/^https?:\/\//, '').replace(/^\*\./, '').replace(/^www\./, '');
  d = d.split(/[/?#\s]/)[0].replace(/:\d+$/, '');
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? d : '';
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function daysAgo(ts) {
  if (!ts) return '';
  const d = Math.floor((Date.now() - ts) / DAY);
  return d <= 0 ? 'today' : `${d}d ago`;
}

function metaContent(html, prop) {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)`, 'i');
  const m = html.match(re);
  return m ? decodeEntities(m[1]) : '';
}

function titleOf(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1].trim()).split(/\s[|–-]\s/)[0] : '';
}

function decodeEntities(s) {
  const t = document.createElement('textarea');
  t.innerHTML = s;
  return t.value;
}

/* ---------- Extraction ---------- */

function extractEmails(html) {
  const text = html.replace(/&#64;|&commat;|\[at\]|\(at\)/gi, '@');
  const found = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}/gi) || [];
  const bad = /\.(png|jpe?g|gif|webp|svg|css|js)$|@(sentry|example\.|domain\.|email\.|yourdomain|yourstore|shopify\.com|wixpress)|^(u00|x22)/i;
  return [...new Set(found.map((e) => e.toLowerCase()))].filter((e) => !bad.test(e)).slice(0, 5);
}

function extractSocials(html) {
  const out = {};
  for (const [name, re] of Object.entries(SOCIAL_PATTERNS)) {
    const m = html.match(re);
    if (m && m.length) out[name] = m[0].replace(/[.,]$/, '');
  }
  return out;
}

function detectTheme(html) {
  const block = html.match(/Shopify\.theme\s*=\s*(\{[\s\S]*?\});/);
  if (!block) return '';
  const schema = block[1].match(/"schema_name"\s*:\s*"([^"]+)"/);
  const name = block[1].match(/"name"\s*:\s*"([^"]+)"/);
  return (schema && schema[1]) || (name && name[1]) || '';
}

function detectApps(html) {
  return APP_SIGNATURES.filter(([, re]) => re.test(html)).map(([name, , cat]) => ({ name, cat }));
}

function findGaps(lead) {
  if (lead.password) return ['Not live yet'];
  const gaps = [];
  const cats = new Set(lead.apps.map((a) => a.cat));
  if (FREE_THEMES.includes((lead.theme || '').toLowerCase())) gaps.push('Free theme');
  if (!cats.has('reviews')) gaps.push('No reviews app');
  if (!cats.has('email')) gaps.push('No email capture');
  if (!cats.has('tracking')) gaps.push('No pixel/analytics');
  if (lead.products != null && lead.products < 10) gaps.push('Few products');
  return gaps;
}

/* ---------- Store check ---------- */

async function checkStore(domain, certSeen) {
  const base = `https://${domain}`;
  const lead = {
    domain, url: base, certSeen: certSeen || null, checkedAt: Date.now(),
    isShopify: false, password: false, name: '', myshopify: '', country: '', city: '',
    currency: '', products: null, estLaunch: null, lastProduct: null, theme: '',
    emails: [], socials: {}, apps: [], gaps: [], leadStatus: 'New',
  };

  // meta.json is a public Shopify endpoint: store name, country, currency, product count
  const [meta, home] = await Promise.all([fetchJSON(`${base}/meta.json`), fetchText(`${base}/`)]);
  const html = home.text || '';

  if (meta && meta.myshopify_domain) {
    lead.isShopify = true;
    lead.name = meta.name || '';
    lead.myshopify = meta.myshopify_domain;
    lead.country = meta.country || '';
    lead.city = meta.city || '';
    lead.currency = meta.currency || '';
    if (Number.isFinite(meta.published_products_count)) lead.products = meta.published_products_count;
  } else if (/cdn\.shopify\.com|Shopify\.shop\s*=|shopify-section|\.myshopify\.com/i.test(html)) {
    lead.isShopify = true;
  }
  if (!lead.isShopify) return lead;

  lead.password = /template-password|password-page|action=["']\/password["']/i.test(html);
  if (!lead.name) lead.name = metaContent(html, 'og:site_name') || titleOf(html) || domain;
  if (!lead.myshopify) {
    const m = html.match(/Shopify\.shop\s*=\s*["']([a-z0-9-]+\.myshopify\.com)/i);
    if (m) lead.myshopify = m[1];
  }
  if (!lead.currency) {
    const m = html.match(/Shopify\.currency\s*=\s*\{\s*"active"\s*:\s*"([A-Z]{3})"/);
    if (m) lead.currency = m[1];
  }
  if (!lead.country) {
    const m = html.match(/Shopify\.country\s*=\s*"([A-Z]{2})"/);
    if (m) lead.country = m[1];
  }
  lead.theme = detectTheme(html);
  lead.apps = detectApps(html);
  lead.socials = extractSocials(html);
  lead.emails = extractEmails(html);

  // products.json: earliest product creation date ≈ when the store was built
  if (!lead.password && !stopRequested) {
    const pj = await fetchJSON(`${base}/products.json?limit=250`);
    if (pj && Array.isArray(pj.products)) {
      if (lead.products == null) lead.products = pj.products.length;
      const created = pj.products.map((p) => Date.parse(p.created_at)).filter(Boolean);
      const published = pj.products.map((p) => Date.parse(p.published_at)).filter(Boolean);
      if (created.length) lead.estLaunch = Math.min(...created);
      if (published.length) lead.lastProduct = Math.max(...published);
    }
  }

  // No email on the homepage? Try the usual contact/policy pages.
  if (!lead.emails.length && !stopRequested) {
    for (const path of ['/pages/contact', '/policies/contact-information', '/policies/privacy-policy']) {
      const r = await fetchText(base + path);
      if (r.text) {
        lead.emails = extractEmails(r.text);
        if (!Object.keys(lead.socials).length) lead.socials = extractSocials(r.text);
      }
      if (lead.emails.length || stopRequested) break;
    }
  }

  lead.gaps = findGaps(lead);
  return lead;
}

/* ---------- Discovery (certificate transparency logs) ---------- */

async function discover(keywords, days, max) {
  const since = Date.now() - days * DAY;
  const found = new Map();

  for (const kw of keywords) {
    if (stopRequested) break;
    const q = kw.includes('%') ? kw : `%${kw}%`;
    const url = `https://crt.sh/?q=${encodeURIComponent(q)}&output=json&exclude=expired&deduplicate=Y`;
    log(`Searching certificate logs for "${kw}"… (can take up to a minute)`);

    let data = await fetchJSON(url, { timeout: 90000, direct: true });
    if (!Array.isArray(data) && !stopRequested) data = await fetchJSON(url, { timeout: 90000 });
    if (!Array.isArray(data)) {
      log(`crt.sh didn't answer for "${kw}". It is often busy; try again, or use a more specific keyword.`, 'warn');
      continue;
    }

    const before = found.size;
    for (const entry of data) {
      const ts = Date.parse(String(entry.entry_timestamp || entry.not_before || '').replace(/Z?$/, 'Z'));
      if (!ts || ts < since) continue;
      for (const raw of String(entry.name_value || '').split('\n')) {
        if (JUNK_PREFIX.test(raw.replace(/^\*\./, ''))) continue;
        const d = normalizeDomain(raw);
        if (!d) continue;
        const prev = found.get(d);
        if (!prev || ts < prev) found.set(d, ts);
      }
    }
    log(`"${kw}": ${found.size - before} new domains with recent certificates`, 'ok');
  }

  return [...found.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([domain, certSeen]) => ({ domain, certSeen }))
    .filter((c) => !leads[c.domain] && !dbLeads[c.domain] && !checked.has(c.domain))
    .slice(0, max);
}

/* ---------- Job runner ---------- */

async function runPool(items, worker, concurrency) {
  let i = 0;
  const lanes = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length && !stopRequested) {
      const item = items[i++];
      await worker(item);
    }
  });
  await Promise.all(lanes);
}

async function processDomains(items) {
  if (!items.length) { log('Nothing new to check.', 'warn'); return; }
  let done = 0;
  let hits = 0;
  setProgress(0, items.length, `Checking ${items.length} domains…`);

  await runPool(items, async ({ domain, certSeen }) => {
    try {
      const lead = await checkStore(domain, certSeen);
      if (lead.isShopify) {
        const prev = leads[domain];
        if (prev) lead.leadStatus = prev.leadStatus || 'New';
        leads[domain] = lead;
        hits++;
        saveLeads();
        render();
        log(`✓ Shopify: ${domain}${lead.password ? ' (password page, pre-launch)' : ''}`, 'ok');
      } else {
        markChecked(domain);
      }
    } catch (e) {
      log(`Error on ${domain}: ${e.message}`, 'warn');
    }
    done++;
    setProgress(done, items.length, `Checked ${done}/${items.length} · ${hits} Shopify stores found`);
  }, Math.max(1, Math.min(10, settings.concurrency)));

  log(stopRequested ? 'Stopped.' : `Done. ${hits} Shopify stores found.`, 'ok');
}

async function startJob(fn) {
  if (busy) return;
  busy = true;
  stopRequested = false;
  toggleButtons(true);
  $('#progressCard').classList.remove('hidden');
  $('#log').innerHTML = '';
  try { await fn(); } finally {
    busy = false;
    toggleButtons(false);
    $('#progressBar').classList.remove('indeterminate');
  }
}

/* ---------- UI: progress & log ---------- */

function setProgress(done, total, text) {
  const bar = $('#progressBar');
  bar.classList.remove('indeterminate');
  bar.style.width = total ? `${Math.round((done / total) * 100)}%` : '0';
  $('#progressText').textContent = text;
}

function setIndeterminate(text) {
  const bar = $('#progressBar');
  bar.style.width = '';
  bar.classList.add('indeterminate');
  $('#progressText').textContent = text;
}

function log(msg, type = '') {
  const box = $('#log');
  const line = document.createElement('div');
  line.className = type;
  line.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
  box.prepend(line);
  while (box.children.length > 200) box.lastChild.remove();
}

function toggleButtons(disabled) {
  ['#discoverBtn', '#checkListBtn', '#clearBtn'].forEach((s) => { $(s).disabled = disabled; });
}

/* ---------- UI: table ---------- */

function launchTs(l) { return l.registered || l.estLaunch || l.certSeen || null; }

function filteredLeads() {
  const q = $('#search').value.trim().toLowerCase();
  const age = Number($('#fAge').value);
  const maxP = $('#fMaxProducts').value === '' ? null : Number($('#fMaxProducts').value);
  const status = $('#fStatus').value;
  const needEmail = $('#fEmail').checked;
  const preOnly = $('#fPassword').checked;

  return allLeads()
    .filter((l) => {
      if (needEmail && !l.emails.length) return false;
      if (preOnly && !l.password) return false;
      if (status && l.leadStatus !== status) return false;
      if (maxP != null && l.products != null && l.products > maxP) return false;
      if (age) {
        const t = launchTs(l);
        if (!t || t < Date.now() - age * DAY) return false;
      }
      if (q) {
        const hay = [l.name, l.domain, l.myshopify, l.theme, l.country, ...l.emails, ...l.apps.map((a) => a.name)]
          .join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => (launchTs(b) || b.checkedAt) - (launchTs(a) || a.checkedAt));
}

function rowHTML(l) {
  const lt = launchTs(l);
  const src = l.registered ? 'domain registered' : l.estLaunch ? 'first product' : l.certSeen ? 'SSL issued' : '';
  const launch = lt
    ? `${fmtDate(lt)}<div class="sub">${daysAgo(lt)} · ${src}</div>`
    : '<span class="sub">–</span>';
  const price = l.priceMin != null
    ? `<div class="sub">${esc(l.currency)} ${l.priceMin}${l.priceMax !== l.priceMin ? `–${l.priceMax}` : ''}</div>` : '';

  const emails = l.emails.map((e) => `<a href="mailto:${esc(e)}">${esc(e)}</a>`).join('');
  const socials = Object.entries(l.socials)
    .map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(n)}</a>`).join('');
  const apps = l.apps.map((a) => `<span class="chip">${esc(a.name)}</span>`).join('');
  const gaps = l.gaps.map((g) => `<span class="chip gap">${esc(g)}</span>`).join('');
  const statuses = ['New', 'Contacted', 'Replied', 'Won', 'Skip']
    .map((s) => `<option${s === l.leadStatus ? ' selected' : ''}>${s}</option>`).join('');

  return `<tr>
    <td>
      <div class="store-name">${esc(l.name || l.domain)}</div>
      <a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.domain)}</a>
      ${l.myshopify ? `<div class="sub">${esc(l.myshopify)}</div>` : ''}
    </td>
    <td>${l.password ? '<span class="badge pre">Pre-launch</span>' : '<span class="badge live">Live</span>'}</td>
    <td>${esc([l.city, l.country].filter(Boolean).join(', ')) || '–'}<div class="sub">${esc(l.currency)}</div></td>
    <td>${l.products ?? '–'}${price}</td>
    <td>${launch}</td>
    <td>${esc(l.theme) || '–'}</td>
    <td class="contact">${emails || '<span class="sub">no email found</span>'}${socials ? `<div class="socials">${socials}</div>` : ''}</td>
    <td><div class="chips">${apps || '<span class="sub">–</span>'}</div></td>
    <td><div class="chips">${gaps}</div></td>
    <td><select data-status="${esc(l.domain)}">${statuses}</select></td>
    <td><button class="del" data-del="${esc(l.domain)}" title="Remove">✕</button></td>
  </tr>`;
}

function render() {
  const rows = filteredLeads();
  $('#leadsBody').innerHTML = rows.map(rowHTML).join('');
  const total = allLeads().length;
  $('#leadCount').textContent = rows.length === total ? rows.length : `${rows.length} / ${total}`;
  $('#emptyState').classList.toggle('hidden', rows.length > 0);
}

/* ---------- CSV export ---------- */

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportCSV() {
  const rows = filteredLeads();
  if (!rows.length) { alert('No leads to export.'); return; }
  const header = ['Store name', 'Domain', 'URL', 'myshopify domain', 'Status', 'City', 'Country', 'Currency',
    'Products', 'Min price', 'Max price', 'Domain registered', 'Est. launch', 'Last product added', 'SSL first seen', 'Theme', 'Emails',
    'Instagram', 'Facebook', 'TikTok', 'X', 'Pinterest', 'YouTube', 'Apps', 'Gaps', 'Lead status'];
  const iso = (t) => (t ? new Date(t).toISOString().slice(0, 10) : '');
  const lines = [header.map(csvCell).join(',')];
  for (const l of rows) {
    lines.push([
      l.name, l.domain, l.url, l.myshopify, l.password ? 'Pre-launch' : 'Live', l.city, l.country, l.currency,
      l.products, l.priceMin, l.priceMax, iso(l.registered), iso(l.estLaunch), iso(l.lastProduct), iso(l.certSeen), l.theme, l.emails.join('; '),
      l.socials.Instagram, l.socials.Facebook, l.socials.TikTok, l.socials.X, l.socials.Pinterest, l.socials.YouTube,
      l.apps.map((a) => a.name).join('; '), l.gaps.join('; '), l.leadStatus,
    ].map(csvCell).join(','));
  }
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `shopify-leads-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- Events ---------- */

function initSettingsForm() {
  $('#proxySelect').value = settings.proxy;
  $('#customProxy').value = settings.customProxy;
  $('#concurrency').value = settings.concurrency;
  $('#timeout').value = settings.timeout;
}

$('#settingsBtn').addEventListener('click', () => $('#settingsPanel').classList.toggle('hidden'));

$('#saveSettings').addEventListener('click', () => {
  settings.proxy = $('#proxySelect').value;
  settings.customProxy = $('#customProxy').value.trim();
  settings.concurrency = Math.max(1, Math.min(10, Number($('#concurrency').value) || 4));
  settings.timeout = Math.max(5, Math.min(120, Number($('#timeout').value) || 20));
  if (settings.proxy === 'custom' && !settings.customProxy.includes('{url}')) {
    alert('Custom proxy URL must contain {url}, e.g. https://my-proxy.example/?url={url}');
    return;
  }
  saveJSON(SETTINGS_KEY, settings);
  $('#settingsPanel').classList.add('hidden');
});

$('#discoverBtn').addEventListener('click', () => startJob(async () => {
  const keywords = $('#keywords').value.split(',').map((s) => s.trim()).filter(Boolean);
  if (!keywords.length) { log('Add at least one keyword.', 'warn'); return; }
  const days = Number($('#days').value);
  const max = Math.max(1, Number($('#maxCandidates').value) || 150);
  setIndeterminate('Searching certificate logs…');
  const candidates = await discover(keywords, days, max);
  if (stopRequested) { log('Stopped.', 'warn'); return; }
  log(`${candidates.length} new domains to check.`);
  await processDomains(candidates);
}));

$('#checkListBtn').addEventListener('click', () => startJob(async () => {
  const domains = [...new Set($('#domainList').value.split(/[\n,]+/).map(normalizeDomain).filter(Boolean))];
  if (!domains.length) { log('Paste at least one valid domain.', 'warn'); return; }
  await processDomains(domains.map((domain) => ({ domain, certSeen: leads[domain]?.certSeen || null })));
}));

$('#stopBtn').addEventListener('click', () => {
  stopRequested = true;
  $('#progressText').textContent = 'Stopping after current requests…';
});

$('#exportBtn').addEventListener('click', exportCSV);

$('#clearBtn').addEventListener('click', () => {
  if (!confirm('Delete your manually checked leads, statuses and hidden list from this browser? (The shared database is not affected.)')) return;
  leads = {};
  checked.clear();
  hidden.clear();
  Object.keys(statusMap).forEach((k) => delete statusMap[k]);
  saveLeads();
  saveStatus();
  saveHidden();
  saveJSON(CHECKED_KEY, []);
  render();
});

$('#leadsBody').addEventListener('change', (e) => {
  const domain = e.target.dataset.status;
  if (domain) {
    statusMap[domain] = e.target.value;
    saveStatus();
    if ($('#fStatus').value) render();
  }
});

$('#leadsBody').addEventListener('click', (e) => {
  const domain = e.target.dataset.del;
  if (!domain) return;
  if (leads[domain]) { delete leads[domain]; saveLeads(); }
  if (dbLeads[domain]) { hidden.add(domain); saveHidden(); }
  render();
});

/* ---------- Shared database (filled by GitHub Actions) ---------- */

async function loadDatabase() {
  const bar = $('#dbBar');
  try {
    const res = await fetch(`data/index.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('no index');
    dbIndex = await res.json();
  } catch {
    bar.classList.add('off');
    $('#dbStatus').textContent = 'No database found yet. Push the data/ folder and enable GitHub Actions (see README).';
    return;
  }

  const months = Object.keys(dbIndex.months || {}).sort().reverse();
  const pick = $('#dbMonths').value;
  const chosen = pick === 'all' ? months : months.slice(0, Number(pick));
  $('#dbStatus').textContent = `Loading ${chosen.length} month(s)…`;

  const next = {};
  await Promise.all(chosen.map(async (m) => {
    try {
      const r = await fetch(`data/stores/${m}.json?t=${dbIndex.updatedAt}`);
      if (!r.ok) return;
      for (const s of await r.json()) next[s.domain] = s;
    } catch { /* skip broken month */ }
  }));
  dbLeads = next;

  const updated = dbIndex.updatedAt
    ? `updated ${new Date(dbIndex.updatedAt).toLocaleString()}` : 'waiting for the first collector run';
  const last = dbIndex.lastRun ? ` · last run found ${dbIndex.lastRun.found} new` : '';
  $('#dbStatus').innerHTML = `<strong>Database:</strong> ${dbIndex.total || 0} Shopify stores total · ${updated}${last}`;
  bar.classList.remove('off');
  render();
}

$('#dbMonths').addEventListener('change', loadDatabase);

['#search', '#fAge', '#fMaxProducts', '#fStatus', '#fEmail', '#fPassword'].forEach((s) => {
  $(s).addEventListener('input', render);
  $(s).addEventListener('change', render);
});

initSettingsForm();
render();
loadDatabase();
