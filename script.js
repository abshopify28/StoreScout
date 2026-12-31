'use strict';

/* =========================================================
   StoreScout – find newly launched online stores
   Detection rules live in detect.js (shared with the GitHub collector).
   ========================================================= */

const D = window.StoreDetect;
const LEADS_KEY = 'storescout_leads_v2';
const CHECKED_KEY = 'storescout_checked_v2';
const SETTINGS_KEY = 'storescout_settings_v2';
const STATUS_KEY = 'storescout_status_v1';
const HIDDEN_KEY = 'storescout_hidden_v1';
const DAY = 86400000;

const $ = (sel) => document.querySelector(sel);

/* ---------- Storage ---------- */

function loadJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { console.warn('Storage full or blocked', e); }
}

const settings = Object.assign(
  { proxy: 'auto', customProxy: '', concurrency: 4, timeout: 20 },
  loadJSON(SETTINGS_KEY, {})
);
let leads = loadJSON(LEADS_KEY, {});                // stores you checked yourself
const checked = new Set(loadJSON(CHECKED_KEY, [])); // checked, no known platform
let dbLeads = {};                                   // stores from the auto-collected database
let dbIndex = null;
const statusMap = loadJSON(STATUS_KEY, {});
const hidden = new Set(loadJSON(HIDDEN_KEY, []));
let busy = false;
let stopRequested = false;
let jobCtrl = null;          // aborting this cancels every request of the running job
let loadError = '';
let countsReady = true;
let dayCounts = null;        // members (not owner): launch-day -> number of stores, from the server
let appMode = 'open';        // 'open' = public data files, 'supabase' = members-only database

const saveLeads = () => saveJSON(LEADS_KEY, leads);
const saveStatus = () => saveJSON(STATUS_KEY, statusMap);
const saveHidden = () => saveJSON(HIDDEN_KEY, [...hidden]);
function markChecked(domain) {
  checked.add(domain);
  saveJSON(CHECKED_KEY, [...checked].slice(-20000));
}

function allLeads() {
  return Object.values(Object.assign({}, dbLeads, leads))
    .filter((l) => !hidden.has(l.domain))
    .map((l) => ({ ...l, platform: l.platform || (l.isShopify ? 'Shopify' : 'Other'), category: l.category || 'General', leadStatus: statusMap[l.domain] || l.leadStatus || 'New' }));
}

/* ---------- Networking ----------
   Websites can't read other websites from the browser (CORS), so requests go through:
   1. "own"  – the /api/fetch helper (works automatically when hosted on Vercel)
   2. public CORS proxies as a fallback (free services; can be slow or blocked)          */

const PUBLIC_PROXIES = {
  allorigins: (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
  codetabs: (u) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}`,
  corsproxy: (u) => `https://corsproxy.io/?url=${encodeURIComponent(u)}`,
};
let ownApi = null;          // null = not tested yet
let preferredProxy = null;  // last public proxy that worked

async function hasOwnApi() {
  if (ownApi !== null) return ownApi;
  try {
    const r = await fetch('api/fetch?ping=1', { cache: 'no-store' });
    ownApi = r.ok && r.headers.get('x-storescout') === '1';
  } catch { ownApi = false; }
  return ownApi;
}

async function fetchVia(kind, url, timeout, tool) {
  let reqUrl;
  if (kind === 'own') reqUrl = `api/fetch?url=${encodeURIComponent(url)}${tool ? '&tool=' + tool : ''}`;
  else if (kind === 'custom') reqUrl = settings.customProxy.replace('{url}', encodeURIComponent(url));
  else if (kind === 'none') reqUrl = url;
  else reqUrl = PUBLIC_PROXIES[kind](url);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  const job = jobCtrl;
  const onStop = () => ctrl.abort();
  if (job) { if (job.signal.aborted) ctrl.abort(); else job.signal.addEventListener('abort', onStop); }
  try {
    const opts = { signal: ctrl.signal };
    if (kind === 'own' && window.SS && window.SS.sb) {
      try { const { data } = await window.SS.sb.auth.getSession(); const tk = data && data.session && data.session.access_token; if (tk) opts.headers = { Authorization: `Bearer ${tk}` }; } catch { /* ignore */ }
    }
    const res = await fetch(reqUrl, opts);
    const text = await res.text();
    if (kind === 'own' && res.headers.get('x-storescout') === '1' && [401, 403, 429, 503].includes(res.status) && /"error"/.test(text)) {
      let m = {}; try { m = JSON.parse(text); } catch { /* ignore */ }
      return { ok: false, status: res.status, text: '', reached: false, proxyFailed: false, blocked: m.error || 'blocked', error: m.message || `blocked (${res.status})` };
    }
    if (kind === 'own' && res.headers.get('x-storescout') === '1') {
      const reached = res.status !== 502;
      return { ok: res.ok, status: res.status, text: reached ? text : '', reached, proxyFailed: false, error: reached ? '' : text };
    }
    const proxyFailed = res.status === 403 || res.status === 429 || res.status >= 500 || res.status === 0;
    return { ok: res.ok, status: res.status, text, reached: !proxyFailed, proxyFailed, error: proxyFailed ? `${kind} returned ${res.status}` : '' };
  } catch (e) {
    return { ok: false, status: 0, text: '', reached: false, proxyFailed: true, error: stopRequested ? 'stopped' : e.name === 'AbortError' ? `${kind} timed out` : `${kind} blocked` };
  } finally {
    clearTimeout(timer);
    if (job) job.signal.removeEventListener('abort', onStop);
  }
}

async function fetchText(url, { timeout = settings.timeout * 1000, tool = '' } = {}) {
  let order;
  if (settings.proxy === 'auto') {
    const pub = Object.keys(PUBLIC_PROXIES);
    if (preferredProxy) pub.sort((a, b) => (a === preferredProxy ? -1 : b === preferredProxy ? 1 : 0));
    order = (await hasOwnApi()) ? (appMode === 'supabase' && window.SS && window.SS.plan !== 'owner' ? ['own'] : ['own', ...pub]) : pub;
  } else {
    order = [settings.proxy === 'custom' && !settings.customProxy.includes('{url}') ? 'allorigins' : settings.proxy];
  }
  const errors = [];
  for (const kind of order) {
    if (stopRequested) break;
    const r = await fetchVia(kind, url, timeout, tool);
    if (!r.proxyFailed) {
      if (kind in PUBLIC_PROXIES) preferredProxy = kind;
      return r;
    }
    errors.push(r.error);
  }
  return { ok: false, status: 0, text: '', reached: false, proxyFailed: true, error: errors.join(', ') || 'stopped' };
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

function registrable(domain) {
  const p = domain.split('.');
  const second = p[p.length - 2];
  const threePart = p.length >= 3 && p[p.length - 1].length === 2 && /^(co|com|org|net|gov|ac|edu|eu)$/.test(second);
  return p.slice(threePart ? -3 : -2).join('.');
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const fmtDate = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');
function daysAgo(ts) {
  const d = Math.floor((Date.now() - ts) / DAY);
  return d <= 0 ? 'today' : `${d}d ago`;
}

let regionNames = null;
try { regionNames = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { /* old browser */ }
function countryName(code) {
  if (!code) return '';
  try { return (regionNames && regionNames.of(code)) || code; } catch { return code; }
}

/* ---------- Store check ---------- */

async function checkStore(domain, certSeen) {
  const base = `https://${domain}`;
  const [metaRes, home] = await Promise.all([fetchText(`${base}/meta.json`), fetchText(`${base}/`)]);
  if (!home.reached || !home.text) {
    return { status: 'unreachable', error: home.error || `HTTP ${home.status}`, blocked: home.blocked };
  }

  let meta = null;
  try { meta = JSON.parse(metaRes.text); } catch { /* not Shopify or blocked */ }

  const lead = D.analyzeHome(domain, home.text, meta);
  Object.assign(lead, { certSeen: certSeen || null, checkedAt: Date.now(), firstSeen: Date.now(), leadStatus: 'New' });

  if (lead.platform === 'Shopify' && !lead.password && !stopRequested) {
    D.applyProducts(lead, await fetchJSON(`${base}/products.json?limit=250`));
  }

  // contact pages: look for email, WhatsApp and phone if the homepage didn't have them
  if ((!lead.emails.length || !lead.whatsapp) && lead.platform !== 'Other' && !stopRequested) {
    for (const p of D.CONTACT_PATHS[lead.platform] || D.CONTACT_PATHS.default) {
      const r = await fetchText(base + p);
      if (r.text && r.ok) D.applyContacts(lead, r.text);
      if ((lead.emails.length && lead.whatsapp) || stopRequested) break;
    }
  }

  if (!stopRequested) {
    lead.registered = D.rdapRegistration(await fetchJSON(`https://rdap.org/domain/${registrable(domain)}`, { timeout: 15000 }));
  }

  lead.launched = D.launchInfo(lead).ts;
  lead.gaps = D.findGaps(lead);
  return { status: 'ok', lead };
}

/* ---------- Discovery (certificate transparency logs) ---------- */

const JUNK_PREFIX = /^(mail|webmail|cpanel|cpcalendars|cpcontacts|webdisk|whm|autodiscover|autoconfig|ftp|smtp|imap|pop|ns\d*|mx\d*|api|cdn|dev|staging|test|admin|portal|vpn|remote|owa|email|status|docs|blog|app|link|links|click|track|go|m)\./i;
const JUNK_SUFFIX = /\.(myshopify\.com|shopify\.com|amazonaws\.com|cloudfront\.net|azurewebsites\.net|herokuapp\.com|vercel\.app|netlify\.app|github\.io|wixsite\.com|wordpress\.com|squarespace\.com)$/i;

// Used by "Find & check" when the niche box is empty (all stores)
const BROAD_KEYWORDS = ['shop', 'store', 'boutique', 'official', 'brand', 'mart', 'online', 'goods', 'collection', 'studio'];

async function discover(keywords, days, max) {
  const since = Date.now() - days * DAY;
  const found = new Map();

  for (const kw of keywords) {
    if (stopRequested) break;
    const q = kw.includes('%') ? kw : `%${kw}%`;
    log(`Searching certificate logs for "${kw}"… (can take up to a minute)`);
    const data = await fetchJSON(`https://crt.sh/?q=${encodeURIComponent(q)}&output=json&exclude=expired&deduplicate=Y`, { timeout: 90000 });
    if (!Array.isArray(data)) {
      log(`crt.sh didn't answer for "${kw}". It is often busy; try again, or use a more specific keyword.`, 'warn');
      continue;
    }
    const before = found.size;
    for (const e of data) {
      const ts = Date.parse(String(e.entry_timestamp || e.not_before || '').replace(/Z?$/, 'Z'));
      if (!ts || ts < since) continue;
      for (const raw of String(e.name_value || '').split('\n')) {
        const clean = raw.replace(/^\*\./, '');
        if (JUNK_PREFIX.test(clean)) continue;
        const d = normalizeDomain(clean);
        if (!d || JUNK_SUFFIX.test(d)) continue;
        if (!found.has(d) || ts < found.get(d)) found.set(d, ts);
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
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length && !stopRequested) await worker(items[i++]);
  }));
}

// keepAll = true for your own list: every reachable site is shown, even if the platform is unknown
async function processDomains(items, keepAll) {
  if (!items.length) { log('Nothing new to check.', 'warn'); return; }
  let done = 0, hits = 0, unreachable = 0;
  setProgress(0, items.length, `Checking ${items.length} domains…`);

  await runPool(items, async ({ domain, certSeen }) => {
    try {
      const r = await checkStore(domain, certSeen);
      if (stopRequested) return;              // stopped: ignore half-finished checks
      if (r.status === 'unreachable') {
        unreachable++;
        log(r.blocked ? `✗ ${domain}: ${r.error}` : `✗ Couldn't open ${domain} (${r.error})`, 'warn');
      } else if (r.lead.platform !== 'Other' || keepAll) {
        hits++;
        if (keepAll) r.lead.manual = true;   // stores you pasted always show, whatever the niche
        leads[domain] = r.lead;
        saveLeads();
        render();
        const L = r.lead, when = L.launched ? new Date(L.launched).toISOString().slice(0, 10) : 'date unknown';
        const bits = [L.platform + (L.password ? ' (pre-launch)' : ''), L.category, L.country || 'country unknown', when, L.products != null ? `${L.products} products` : '', L.theme ? `theme ${L.theme}` : '', L.emails.length ? 'email' : '', L.whatsapp ? 'WhatsApp' : ''].filter(Boolean);
        log(`✓ ${domain}: ${bits.join(' · ')}`, 'ok');
      } else {
        markChecked(domain);
      }
    } catch (e) {
      log(`Error on ${domain}: ${e.message}`, 'warn');
    }
    done++;
    setProgress(done, items.length, `Checked ${done}/${items.length} · ${hits} stores found${unreachable ? ` · ${unreachable} couldn't be opened` : ''}`);
  }, Math.max(1, Math.min(10, settings.concurrency)));

  if (stopRequested) return;
  log(`Done. ${hits} stores found.`, 'ok');
  if (unreachable && unreachable === done) {
    log(ownApi
      ? 'No site could be opened. Check the addresses are correct and the sites are online.'
      : 'No site could be opened. The free public proxies are blocking requests. Host the app on Vercel (it has its own built-in fetch helper), or pick another proxy in ⚙ Settings.', 'warn');
  }
}

async function startJob(fn) {
  if (busy) return;
  busy = true;
  stopRequested = false;
  jobCtrl = new AbortController();
  toggleButtons(true);
  $('#stopBtn').disabled = false;
  $('#progressCard').classList.remove('hidden');
  $('#log').innerHTML = '';
  try { await fn(); } finally {
    busy = false;
    jobCtrl = null;
    toggleButtons(false);
    $('#stopBtn').disabled = true;
    $('#progressBar').classList.remove('indeterminate');
    if (stopRequested) {
      $('#progressText').textContent = 'Stopped.';
      log('Stopped.', 'warn');
    }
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

/* ---------- Filters ---------- */

function launchTs(l) { return D.launchInfo(l).ts; }

function fillSelect(sel, values, labelFn = (v) => v) {
  const el = $(sel);
  const current = el.value;
  el.innerHTML = '<option value="">All</option>' + values.map((v) => `<option value="${esc(v)}">${esc(labelFn(v))}</option>`).join('');
  if ([...el.options].some((o) => o.value === current)) el.value = current;
}

function refreshFilterOptions() {
  const all = allLeads();
  const count = (key) => all.reduce((m, l) => { if (l[key]) m[l[key]] = (m[l[key]] || 0) + 1; return m; }, {});
  const pc = count('platform'), cc = count('country'), kc = count('category');
  fillSelect('#fPlatform', D.platforms, (p) => `${p}${pc[p] ? ` (${pc[p]})` : ''}`);
  const live = (window.SS_CONFIG || {}).livePlatforms;
  if (live) {
    const order = [...live, ...D.platforms.filter((p) => !live.includes(p) && p !== 'Other')];
    const cur = $('#fPlatform').value;
    $('#fPlatform').innerHTML = '<option value="">All</option>' + order.map((p) => live.includes(p)
      ? `<option value="${esc(p)}">${esc(p)}${pc[p] ? ` (${pc[p]})` : ''}</option>`
      : `<option value="${esc(p)}" disabled>${esc(p)} — Coming soon</option>`).join('');
    $('#fPlatform').value = cur;
  }
  fillSelect('#fCountry', Object.keys(cc).sort((a, b) => countryName(a).localeCompare(countryName(b))), (c) => `${countryName(c)} (${cc[c]})`);
  fillSelect('#fCategory', D.categories, (c) => `${c}${kc[c] ? ` (${kc[c]})` : ''}`);
}

/* ---------- Platform and category chips (counts for the whole database) ---------- */
let chipCounts = null, showAllCats = false;
const CAT_SHOWN = 12;

async function loadFilterCounts() {
  try {
    const { data, error } = await window.SS.sb.rpc('store_filter_counts');
    if (error || !Array.isArray(data)) return;
    if (data.length && data[0].kind) {            // older version of the database function: no per-platform categories
      chipCounts = { rows: [], old: data };
    } else {
      chipCounts = { rows: data.map((r) => ({ p: r.platform, c: r.category, n: Number(r.n) })) };
    }
    renderChips();
  } catch { /* chips are optional */ }
}

function renderChips() {
  const box = $('#chipBox');
  if (!chipCounts) { box.classList.add('hidden'); return; }
  const live = (window.SS_CONFIG || {}).livePlatforms || ['Shopify'];
  const chip = (kind, name, n, on) => `<button type="button" class="chip${on ? ' on' : ''}" data-kind="${kind}" data-name="${esc(name)}" aria-pressed="${on}"><span class="cw">New </span>${esc(name)}<span class="cw"> stores</span> <b>${n.toLocaleString()}</b></button>`;
  const curP = $('#fPlatform').value, curC = $('#fCategory').value;
  const platTotals = {}, catTotals = {};
  if (chipCounts.old) {
    chipCounts.old.forEach((r) => { (r.kind === 'platform' ? platTotals : catTotals)[r.name] = Number(r.n); });
  } else {
    chipCounts.rows.forEach((r) => {
      platTotals[r.p] = (platTotals[r.p] || 0) + r.n;
      if (!curP || r.p === curP) catTotals[r.c] = (catTotals[r.c] || 0) + r.n;   // categories follow the chosen platform
    });
  }
  const plats = live.map((p) => [p, platTotals[p] || 0]).sort((a, b) => b[1] - a[1]);
  $('#platChips').innerHTML = plats.map(([p, n]) => chip('platform', p, n, p === curP)).join('');
  const cats = Object.entries(catTotals).sort((a, b) => b[1] - a[1]);
  const shown = showAllCats ? cats : cats.filter(([c], i) => i < CAT_SHOWN || c === curC);
  $('#catChips').innerHTML = shown.map(([c, n]) => chip('category', c, n, c === curC)).join('');
  $('#catMore').classList.toggle('hidden', cats.length <= CAT_SHOWN);
  $('#catMore').textContent = showAllCats ? 'Show fewer categories' : 'Show all categories';
  box.classList.remove('hidden');
}

$('#chipBox').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  const sel = b.dataset.kind === 'platform' ? $('#fPlatform') : $('#fCategory');
  const want = b.classList.contains('on') ? '' : b.dataset.name;
  if (want && ![...sel.options].some((o) => o.value === want && !o.disabled)) return;
  sel.value = want;
  render();
});
$('#catMore').addEventListener('click', () => { showAllCats = !showAllCats; renderChips(); });

/* ---------- Message helper (full for upgraded users and the owner; trial users see it locked) ---------- */
let msgLead = null, msgChannel = 'email', msgVariant = 0, msgEdited = false;
const lsGet = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

function msgFill() {
  if (!msgLead) return;
  const m = window.SSMessage.build(msgLead, { channel: msgChannel, name: $('#msgName').value, offer: $('#msgOffer').value, variant: msgVariant });
  $('#msgSubject').value = m.subject;
  $('#msgBody').value = m.body;
  msgEdited = false;
  $('#msgSubjWrap').classList.toggle('hidden', msgChannel !== 'email');
  const wa = D.whatsappLink(msgLead);
  $('#msgWa').classList.toggle('hidden', !(wa && msgChannel === 'whatsapp'));
  if (wa) $('#msgWa').href = `${wa.url}${wa.url.includes('?') ? '&' : '?'}text=${encodeURIComponent(m.body)}`;
  const email = (msgLead.emails || [])[0];
  $('#msgMail').classList.toggle('hidden', !(email && msgChannel === 'email'));
  if (email) $('#msgMail').href = `mailto:${email}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`;
  $('#msgCopy').textContent = 'Copy message';
}
function openMsg(domain) {
  if (!msgVisible()) return;
  msgLead = allLeads().find((x) => x.domain === domain);
  if (!msgLead) return;
  document.querySelector('.msg-card').classList.toggle('locked', isTrial());
  $('#msgLock').classList.toggle('hidden', !isTrial());
  if (isTrial()) { $('#msgTitle').textContent = 'Message writer'; $('#msgView').classList.remove('hidden'); return; }
  msgChannel = (msgLead.emails || []).length || !D.whatsappLink(msgLead) ? 'email' : 'whatsapp';
  msgVariant = 0;
  $('#msgName').value = lsGet('ss_msg_name');
  $('#msgOffer').value = lsGet('ss_msg_offer');
  $('#msgTitle').textContent = `Message for ${msgLead.name || msgLead.domain}`;
  document.querySelectorAll('.msg-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.ch === msgChannel));
  msgFill();
  $('#msgView').classList.remove('hidden');
}
$('#leadsBody').addEventListener('click', (e) => { const b = e.target.closest('[data-msg]'); if (b) openMsg(b.dataset.msg); });
$('#msgUpgrade').addEventListener('click', () => { $('#msgView').classList.add('hidden'); const u = $('#upgradeBtn'); if (u) u.click(); });
$('#msgClose').addEventListener('click', () => $('#msgView').classList.add('hidden'));
$('#msgView').addEventListener('click', (e) => { if (e.target.id === 'msgView') $('#msgView').classList.add('hidden'); });
document.querySelector('.msg-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-ch]'); if (!b) return;
  msgChannel = b.dataset.ch; msgVariant = 0;
  document.querySelectorAll('.msg-tabs button').forEach((x) => x.classList.toggle('on', x === b));
  msgFill();
});
$('#msgNext').addEventListener('click', () => { msgVariant++; msgFill(); });
['#msgName', '#msgOffer'].forEach((sel) => $(sel).addEventListener('input', () => {
  lsSet('ss_msg_name', $('#msgName').value); lsSet('ss_msg_offer', $('#msgOffer').value); msgFill();
}));
$('#msgBody').addEventListener('input', () => { msgEdited = true; });
$('#msgCopy').addEventListener('click', async () => {
  const text = (msgChannel === 'email' && $('#msgSubject').value ? `Subject: ${$('#msgSubject').value}\n\n` : '') + $('#msgBody').value;
  try { await navigator.clipboard.writeText(text); }
  catch { $('#msgBody').select(); document.execCommand('copy'); }
  $('#msgCopy').textContent = 'Copied!';
  setTimeout(() => { $('#msgCopy').textContent = 'Copy message'; }, 2000);
});

/* ---------- Launch date picker ---------- */

let selectedDay = '';   // 'YYYY-MM-DD' in your local time, '' = all dates
const pad2 = (n) => String(n).padStart(2, '0');
function localDay(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function firstDay() {
  return (dbIndex && dbIndex.since) || '2026-12-01';
}

/* Members: the date buttons follow the chosen platform, category and country */
let lastCountKey = '||', dcToken = 0, dayCountsFailed = false;
const filterKey = () => [$('#fPlatform').value, $('#fCategory').value, $('#fCountry').value].join('|');
let countsBusy = false;
async function refreshDayCounts() {
  if (!dayCounts || !window.SS || !window.SS.sb) return;
  const mine = ++dcToken;
  countsBusy = true; renderDays([]);                    // show "…" while the new numbers load
  const { data, error } = await window.SS.sb.rpc('store_day_counts', {
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    p_platform: $('#fPlatform').value || null, p_category: $('#fCategory').value || null, p_country: $('#fCountry').value || null,
  });
  if (mine !== dcToken) return;                          // a newer click is already loading
  countsBusy = false;
  if (error || !Array.isArray(data)) {
    console.error('store_day_counts failed', error);
    dayCountsFailed = true;
    renderDays([]);
    return;
  }
  dayCountsFailed = false;
  const fresh = {};
  for (const r of data) fresh[r.day] = Number(r.n);
  dayCounts = fresh;
  renderDays([]);
}

function renderDays(baseRows) {
  let counts = {};
  if (dayCounts) counts = dayCounts;
  else for (const l of baseRows) {
    const t = launchTs(l);
    if (t) { const k = localDay(t); counts[k] = (counts[k] || 0) + 1; }
  }
  const days = [];
  const start = new Date(`${firstDay()}T00:00:00`);
  for (let d = new Date(); d >= start; d.setDate(d.getDate() - 1)) days.push(localDay(d.getTime()));
  const chip = (k, top, bottom, n, cls = '') =>
    `<button type="button" class="day${k === selectedDay ? ' on' : ''}${n ? '' : ' zero'}${cls}" data-day="${k}">
      <span class="d-top">${top}</span><span class="d-mid">${bottom}</span><span class="d-n">${dayCountsFailed ? 'tap to open' : (countsReady && !countsBusy) ? `${n} store${n === 1 ? '' : 's'}` : '…'}</span></button>`;
  const allCount = baseRows.length;
  const hint = '<div class="day on pick-hint"><span class="d-top">Pick</span><span class="d-mid">a date</span><span class="d-n">to see leads</span></div>';
  $('#dayStrip').innerHTML = (dayCounts ? (selectedDay ? '' : hint) : chip('', 'All', 'dates', allCount, ' all')) + days.map((k) => {
    const d = new Date(`${k}T00:00:00`);
    const top = d.toLocaleDateString(undefined, { weekday: 'short' });
    const mid = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    return chip(k, top, mid, counts[k] || 0);
  }).join('');
  const picker = $('#dayPicker');
  picker.min = firstDay();
  picker.max = localDay(Date.now());
  picker.value = selectedDay;
  $('#dayLabel').textContent = selectedDay
    ? `Showing stores launched on ${new Date(`${selectedDay}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`
    : (dayCounts ? (loadError || 'Click a date to see the stores launched that day.') : 'Click a date to see the stores launched that day, or choose All dates.');
}

let renderLimit = 60, skipChips = false;
const dayCache = new Map();     // day -> { t, data }  (kept for 2 minutes, makes repeat clicks instant)
const dayPending = new Map();   // day -> promise (started on finger-down, before the click lands)
const tzName = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
function fetchDay(day) {
  const c = dayCache.get(day);
  if (c && Date.now() - c.t < 120000) return Promise.resolve(c.res);
  if (dayPending.has(day)) return dayPending.get(day);
  const p = window.SS.sb.rpc('stores_for_day', { p_day: day, tz: tzName() }).then((res) => {
    dayPending.delete(day);
    if (!res.error) dayCache.set(day, { t: Date.now(), res });
    return res;
  }, (e) => { dayPending.delete(day); return { error: e, data: null }; });
  dayPending.set(day, p);
  return p;
}
function markDay(k) {                       // update the date buttons instantly, no full redraw
  document.querySelectorAll('#dayStrip .day').forEach((b) => b.classList.toggle('on', b.dataset.day === k && k !== ''));
  const ph = document.querySelector('#dayStrip .pick-hint'); if (ph && k) ph.remove();
}

async function selectDay(k) {
  selectedDay = k || '';
  renderLimit = 60;
  if (selectedDay) $('#fAge').value = '0';
  markDay(selectedDay);
  if (dayCounts) {
    if (selectedDay) {
      const body = $('#leadsBody'); body.classList.add('busy');
      const mine = selectedDay;
      await loadDay(selectedDay);
      body.classList.remove('busy');
      if (mine !== selectedDay) return;     // user already tapped another date
    } else { dbLeads = {}; $('#dbStatus').textContent = 'Pick a launch date to see its stores.'; }
  }
  skipChips = true; render(); skipChips = false;
  if (selectedDay) {
    const on = $('#dayStrip .day.on');
    if (on) on.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'auto' });
  }
}

function filteredLeads(ignoreDay = false) {
  const niche = D.nicheTerms($('#niche').value);
  const q = $('#search').value.trim().toLowerCase();
  const platform = $('#fPlatform').value;
  const country = $('#fCountry').value;
  const category = $('#fCategory').value;
  const age = Number($('#fAge').value);
  const maxP = $('#fMaxProducts').value === '' ? null : Number($('#fMaxProducts').value);
  const status = $('#fStatus').value;
  const social = $('#fSocial').value;
  const needEmail = $('#fEmail').checked;
  const preOnly = $('#fPassword').checked;

  return allLeads()
    .filter((l) => {
      if (!l.manual && !D.matchesNiche(l, niche)) return false;
      if (platform && l.platform !== platform) return false;
      if (country && l.country !== country) return false;
      if (category && l.category !== category) return false;
      if (social && !l.locked && !(social === '*' ? Object.keys(l.socials || {}).some((k) => k !== 'WhatsApp') : (l.socials || {})[social])) return false;
      if (needEmail && !(l.emails || []).length) return false;
      if (preOnly && !l.password) return false;
      if (status && l.leadStatus !== status) return false;
      if (maxP != null && l.products != null && l.products > maxP) return false;
      if (age) {
        const t = launchTs(l);
        if (!t || t < Date.now() - age * DAY) return false;
      }
      if (selectedDay && !ignoreDay && !dayCounts) {
        const t = launchTs(l);
        if (!t || localDay(t) !== selectedDay) return false;
      }
      if (q) {
        const hay = [l.name, l.domain, l.myshopify, l.theme, l.platform, l.category, countryName(l.country), l.description,
          ...(l.emails || []), ...(l.apps || []).map((a) => a.name)].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => (launchTs(b) || b.checkedAt || 0) - (launchTs(a) || a.checkedAt || 0));
}

/* ---------- Table ---------- */

function lockedRowHTML(l, n) {
  const blur = (t) => `<span class="blur">${t}</span>`;
  return `<tr class="locked">
    <td class="num">${n}</td>
    <td><div class="store-name">${blur('Hidden store name')}</div>${blur('hidden-domain.com')}
      <div class="tags"><span class="plat">${esc(l.platform || '')}</span></div></td>
    <td><span class="chip cat">${esc(l.category || '')}</span></td>
    <td>${esc(countryName(l.country)) || '–'}</td>
    <td>${blur('00')}</td><td>${blur('Dec 00, 2026')}</td><td>${blur('Theme name')}</td>
    <td>${blur('+000 000 0000')}</td><td>${blur('name@hidden.com')}</td><td>${blur('IG FB')}</td>
    <td>${blur('Klaviyo')}</td><td>${blur('No reviews')}</td><td></td><td></td>
  </tr>`;
}

const msgVisible = () => (window.SS && window.SS.plan === 'owner') || (window.SS_CONFIG || {}).messagesForMembers !== false;
const isTrial = () => Boolean(window.SS && window.SS.plan === 'trial');

const msgBtn = (l) => (msgVisible()
  ? `<div><button type="button" class="msg-btn${isTrial() ? ' lock' : ''}" data-msg="${esc(l.domain)}">${isTrial() ? '🔒 Message (Pro)' : '✉ Write message'}</button></div>`
  : '');

function rowHTML(l, n) {
  const { ts: lt, src } = D.launchInfo(l);
  const launch = lt ? `${fmtDate(lt)}<div class="sub">${daysAgo(lt)} · ${src}</div>` : '<span class="sub">–</span>';
  const price = l.priceMin != null
    ? `<div class="sub">${esc(l.currency)} ${l.priceMin}${l.priceMax !== l.priceMin ? `–${l.priceMax}` : ''}</div>` : '';
  const emails = (l.emails || []).map((e) => `<a href="mailto:${esc(e)}">${esc(e)}</a>`).join('');
  const socials = Object.entries(l.socials || {})
    .map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(n)}</a>`).join('');
  const SOC = { Instagram: ['IG', '#e1306c'], Facebook: ['FB', '#1877f2'], TikTok: ['TT', '#111'], X: ['X', '#000'],
    Pinterest: ['Pin', '#e60023'], YouTube: ['YT', '#ff0000'] };
  const socialCell = Object.entries(SOC).filter(([n]) => (l.socials || {})[n])
    .map(([n, [ab, col]]) => `<a class="soc" style="background:${col}" href="${esc(l.socials[n])}" target="_blank" rel="noopener" title="${n}">${ab}</a>`).join('');
  const apps = (l.apps || []).map((a) => `<span class="chip">${esc(a.name)}</span>`).join('');
  const gaps = (l.gaps || []).map((g) => `<span class="chip gap">${esc(g)}</span>`).join('');
  const statuses = ['New', 'Contacted', 'Replied', 'Won', 'Skip']
    .map((s) => `<option${s === l.leadStatus ? ' selected' : ''}>${s}</option>`).join('');
  const wa = D.whatsappLink(l);
  const phone = (l.phones || [])[0];
  const waCell = wa
    ? `<a class="wa-btn" href="${esc(wa.url)}" target="_blank" rel="noopener">WhatsApp</a><div class="sub">+${esc(wa.number)}${wa.confirmed ? '' : ' · phone, may be on WhatsApp'}</div>`
    : phone ? `<a href="tel:${esc(phone)}">${esc(phone)}</a><div class="sub">phone</div>` : '<span class="sub">–</span>';
  const state = l.password ? '<span class="badge pre">Pre-launch</span>' : '<span class="badge live">Live</span>';
  const platCls = l.platform === 'Shopify' ? 'plat shopify' : 'plat';

  return `<tr>
    <td class="num">${n}</td>
    <td>
      <div class="store-name">${esc(l.name || l.domain)}</div>
      <a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.domain)}</a>
      ${msgBtn(l)}
      <div class="tags"><span class="${platCls}">${esc(l.platform)}</span>${state}</div>
    </td>
    <td><span class="chip cat">${esc(l.category)}</span></td>
    <td>${esc(countryName(l.country)) || '–'}${l.city ? `<div class="sub">${esc(l.city)}</div>` : ''}</td>
    <td>${l.products ?? '–'}${price}</td>
    <td>${launch}</td>
    <td>${esc(l.theme) || '–'}</td>
    <td>${waCell}</td>
    <td class="contact">${emails || '<span class="sub">no email found</span>'}</td>
    <td${socialCell ? '' : ' class="nv"'}><div class="soc-row">${socialCell || '<span class="sub">–</span>'}</div></td>
    <td${apps ? '' : ' class="nv"'}><div class="chips">${apps || '<span class="sub">–</span>'}</div></td>
    <td${gaps ? '' : ' class="nv"'}><div class="chips">${gaps}</div></td>
    <td><select data-status="${esc(l.domain)}">${statuses}</select></td>
    <td><button class="del" data-del="${esc(l.domain)}" title="Remove">✕</button></td>
  </tr>`;
}

function render() {
  if (dayCounts && countsReady) { const k = filterKey(); if (k !== lastCountKey) { lastCountKey = k; refreshDayCounts(); } }
  refreshFilterOptions();
  if (!skipChips) renderChips();
  renderDays(filteredLeads(true));
  const rows = filteredLeads();
  const total = allLeads().length;
  rows.sort((a, b) => (a.locked ? 1 : 0) - (b.locked ? 1 : 0));   // opened leads first, locked after
  let html = '', noteDone = false;
  const lockedN = rows.filter((l) => l.locked).length;
  rows.slice(0, renderLimit).forEach((l, i) => {
    if (l.locked && !noteDone) {
      noteDone = true;
      html += `<tr class="lock-note"><td colspan="14">🔒 <strong>${lockedN} more lead${lockedN === 1 ? '' : 's'}</strong> launched on this date. <a href="#" data-upgrade>Upgrade to unlock all leads</a></td></tr>`;
    }
    html += l.locked ? lockedRowHTML(l, i + 1) : rowHTML(l, i + 1);
  });
  if (rows.length > renderLimit) html += `<tr class="more-row"><td colspan="14"><button type="button" class="btn" data-more>Show ${Math.min(60, rows.length - renderLimit)} more of ${rows.length - renderLimit} left</button></td></tr>`;
  $('#leadsBody').innerHTML = html;
  $('#leadCount').textContent = rows.length === total ? rows.length : `${rows.length} / ${total}`;
  $('#emptyState').classList.toggle('hidden', rows.length > 0);
  $('#moreNote').classList.add('hidden');
}

/* ---------- CSV export ---------- */

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportCSV() {
  const rows = filteredLeads().filter((l) => !l.locked);
  if (!rows.length) { alert('No leads to export.'); return; }
  const header = ['Store name', 'Domain', 'URL', 'Platform', 'Category', 'Status', 'Country', 'City', 'Currency',
    'Products', 'Min price', 'Max price', 'Domain registered', 'First product', 'Last product added', 'SSL first seen',
    'Theme', 'myshopify domain', 'Emails', 'WhatsApp number', 'WhatsApp link', 'Phones', 'Instagram', 'Facebook', 'TikTok', 'X', 'Pinterest', 'YouTube', 'WhatsApp',
    'Apps', 'Gaps', 'Description', 'Lead status'];
  const iso = (t) => (t ? new Date(t).toISOString().slice(0, 10) : '');
  const lines = [header.map(csvCell).join(',')];
  for (const l of rows) {
    const s = l.socials || {};
    lines.push([
      l.name, l.domain, l.url, l.platform, l.category, l.password ? 'Pre-launch' : 'Live', countryName(l.country), l.city, l.currency,
      l.products, l.priceMin, l.priceMax, iso(l.registered), iso(l.estLaunch), iso(l.lastProduct), iso(l.certSeen),
      l.theme, l.myshopify, (l.emails || []).join('; '),
      (D.whatsappLink(l) || {}).number ? '+' + D.whatsappLink(l).number : '', (D.whatsappLink(l) || {}).url || '', (l.phones || []).join('; '), s.Instagram, s.Facebook, s.TikTok, s.X, s.Pinterest, s.YouTube, s.WhatsApp,
      (l.apps || []).map((a) => a.name).join('; '), (l.gaps || []).join('; '), l.description, l.leadStatus,
    ].map(csvCell).join(','));
  }
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `store-leads-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- Shared database (filled by GitHub Actions) ---------- */

/* Members-only database (Supabase): only readable with an active trial, paid plan or owner account */
async function loadDay(day) {
  const sb = window.SS.sb;
  $('#dbStatus').textContent = 'Loading leads…';
  const { data, error } = await fetchDay(day);
  if (day !== selectedDay) return;                    // a newer date was tapped meanwhile
  if (error) {
    dbLeads = {};
    $('#dbStatus').textContent = /ended|Upgrade/i.test(error.message) ? 'Your free trial has ended. Upgrade to see leads.' : `Could not load leads: ${error.message}`;
    return;
  }
  const next = {};
  for (const r of data || []) if (r.data && r.data.domain) next[r.data.domain] = r.data;
  dbLeads = next;
  showTrialStatus(Object.values(next).filter((l) => !l.locked).length, day, Object.keys(next).length);   // fills in a moment later
}

async function showTrialStatus(n, day, all) {
  const sb = window.SS.sb;
  const { data: t } = await sb.rpc('trial_status');
  const pretty = new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  if (t && t.plan === 'trial') {
    const left = Math.max(0, Math.min(t.daily - t.used_today, t.daily * t.days + (t.bonus || 0) - t.used_total));
    $('#dbStatus').innerHTML = `<strong>Free trial:</strong> ${t.used_today} of ${t.daily} new leads used today · ${t.used_total} of ${t.daily * t.days + (t.bonus || 0)} in total · ${left} left today. ${all} stores launched on ${pretty}: ${n} unlocked for you, the rest are locked. Upgrade to unlock all.`;
  } else {
    $('#dbStatus').innerHTML = `<strong>${n}</strong> store${n === 1 ? '' : 's'} launched on ${pretty}`;
  }
}

async function loadFromSupabase() {
  const sb = window.SS.sb;
  if (window.SS.plan !== 'owner') {            // trial and paid members: one day at a time
    const bar = $('#dbBar');
    const C0 = window.SS_CONFIG || {};
    dbIndex = { since: C0.since || '2026-12-01' };
    $('#ageWrap').classList.add('hidden');
    $('#monthsWrap').classList.add('hidden');
    dayCounts = {};                       // members never get the "All dates" button
    document.querySelector('.day-title').textContent = 'PICK A DATE FOR YOUR LEADS';
    loadFilterCounts();
    const { data, error } = await sb.rpc('store_day_counts', { tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', p_platform: null, p_category: null, p_country: null });
    if (error) {
      loadError = /Upgrade/i.test(error.message) ? 'Upgrade to see leads.' : `Could not load the dates: ${error.message}`;
      $('#dbStatus').textContent = loadError; renderDays([]); return;
    }
    for (const r of data || []) dayCounts[r.day] = Number(r.n);
    countsReady = true;
    bar.classList.remove('off');
    dbLeads = {};
    $('#dbStatus').textContent = 'Pick a launch date below to see its stores.';
    return;
  }
  loadFilterCounts();
  const C = window.SS_CONFIG || {};
  const bar = $('#dbBar');
  const pick = $('#dbMonths').value;
  const cutoff = pick === 'all' ? null : new Date(Date.now() - Number(pick) * DAY).toISOString();
  const max = C.maxStoresToLoad || 30000;
  dbIndex = { since: C.since || '2026-12-01' };
  $('#dbStatus').textContent = 'Loading stores…';

  const { data: stats0 } = await sb.rpc('store_stats');
  const guess = stats0 && stats0.total != null ? Math.min(Number(stats0.total), max) : max;
  const pages = Math.max(1, Math.ceil(guess / 1000));
  const next = {};
  let nextPage = 0, failed = '', finished = 0;
  const worker = async () => {
    while (!failed) {
      const pg = nextPage++;
      if (pg >= pages) return;
      let q = sb.from('stores').select('data').order('first_seen', { ascending: false }).order('domain').range(pg * 1000, pg * 1000 + 999);
      if (cutoff) q = q.gte('first_seen', cutoff);
      const { data, error } = await q;
      if (error) { failed = error.message; return; }
      for (const r of data) if (r.data && r.data.domain) next[r.data.domain] = r.data;
      finished++;
      dbLeads = Object.assign({}, next);                       // show stores as they arrive
      $('#dbStatus').textContent = `Loading stores… ${Object.keys(next).length}`;
      if (finished === 1 || finished % 3 === 0) render();
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, pages) }, worker));
  if (failed) { $('#dbStatus').textContent = `Could not load stores: ${failed}`; bar.classList.add('off'); return; }
  dbLeads = next;

  const stats = stats0;
  const total = stats && stats.total != null ? stats.total : Object.keys(next).length;
  const updated = stats && stats.updated ? ` · newest added ${new Date(stats.updated).toLocaleString()}` : '';
  const loaded = Object.keys(next).length < total ? ` · showing the newest ${Object.keys(next).length}` : '';
  $('#dbStatus').innerHTML = `<strong>Database:</strong> ${total} stores since ${fmtDate(Date.parse(dbIndex.since))}${updated}${loaded}`;
  bar.classList.remove('off');
  render();
}

async function loadDatabase() {
  if (appMode === 'supabase') return loadFromSupabase();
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

  // files are named by day (YYYY-MM-DD); older versions used months (YYYY-MM)
  const files = Object.keys(Object.assign({}, dbIndex.months || {}, dbIndex.files || {})).sort().reverse();
  const pick = $('#dbMonths').value;
  const cutoff = pick === 'all' ? '' : new Date(Date.now() - Number(pick) * DAY).toISOString().slice(0, 10);
  const chosen = files.filter((k) => !cutoff || k >= cutoff.slice(0, k.length));
  $('#dbStatus').textContent = `Loading ${chosen.length} day file(s)…`;

  const next = {};
  for (let i = 0; i < chosen.length; i += 20) {          // 20 files at a time
    await Promise.all(chosen.slice(i, i + 20).map(async (k) => {
      try {
        const r = await fetch(`data/stores/${k}.json?t=${dbIndex.updatedAt}`);
        if (!r.ok) return;
        for (const s of await r.json()) if (!next[s.domain]) next[s.domain] = s;
      } catch { /* skip broken file */ }
    }));
  }
  dbLeads = next;

  const since = dbIndex.since ? ` since ${fmtDate(Date.parse(dbIndex.since))}` : '';
  const updated = dbIndex.updatedAt ? `updated ${new Date(dbIndex.updatedAt).toLocaleString()}` : 'waiting for the first collector run';
  const last = dbIndex.lastRun ? ` · last run found ${dbIndex.lastRun.found} new` : '';
  $('#dbStatus').innerHTML = `<strong>Database:</strong> ${dbIndex.total || 0} stores${since} · ${updated}${last}`;
  bar.classList.remove('off');
  render();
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
  const niche = $('#niche').value.split(',').map((s) => s.trim()).filter(Boolean);
  const keywords = niche.length ? niche : BROAD_KEYWORDS;
  log(niche.length ? `Niche search: ${niche.join(', ')}` : 'Niche box is empty, so searching for all kinds of new stores…');
  const days = Number($('#days').value);
  const max = Math.max(1, Number($('#maxCandidates').value) || 150);
  setIndeterminate('Searching certificate logs…');
  const candidates = await discover(keywords, days, max);
  if (stopRequested) return;
  log(`${candidates.length} new domains to check.`);
  await processDomains(candidates, false);
}));

const MEMBER_CHECK_MAX = 20;      // paid members: stores per batch
const TRIAL_CHECK_DAILY = 15;    // free trial: stores per day
const isTrialUser = () => Boolean(window.SS && window.SS.plan === 'trial');
async function checkUsage() {
  try { const { data } = await window.SS.sb.rpc('my_check_usage'); return data || null; } catch { return null; }
}
async function showCheckLimit() {
  if (!document.body.classList.contains('not-owner')) { $('#checkLimit').textContent = ''; return; }
  if (isTrialUser()) {
    const u = await checkUsage(), lim = (u && u.limit) || TRIAL_CHECK_DAILY;
    $('#checkLimit').textContent = `Free trial: ${u ? Math.min(lim, Number(u.used) || 0) : 0} of ${lim} store checks used today. Upgrade for more.`;
  } else $('#checkLimit').textContent = `You can check up to ${MEMBER_CHECK_MAX} stores at a time.`;
}
$('#checkListBtn').addEventListener('click', () => startJob(async () => {
  let domains = [...new Set($('#domainList').value.split(/[\n,]+/).map(normalizeDomain).filter(Boolean))];
  if (isTrialUser()) {
    const u = await checkUsage(), lim = (u && u.limit) || TRIAL_CHECK_DAILY, left = lim - (Number(u && u.used) || 0);
    if (left <= 0) { log(`You have used your ${lim} free store checks for today. They reset tomorrow, or upgrade for more.`, 'warn'); return; }
    if (domains.length > left) { log(`Free trial: checking the first ${left} stores (${lim} a day).`, 'warn'); domains = domains.slice(0, left); }
  } else if (document.body.classList.contains('not-owner') && domains.length > MEMBER_CHECK_MAX) {
    log(`Checking the first ${MEMBER_CHECK_MAX} stores. Paste the rest in a second batch.`, 'warn');
    domains = domains.slice(0, MEMBER_CHECK_MAX);
  }
  if (!domains.length) { log('Paste at least one valid domain.', 'warn'); return; }
  domains.forEach((d) => { hidden.delete(d); checked.delete(d); });
  saveHidden();
  await processDomains(domains.map((domain) => ({ domain, certSeen: (leads[domain] || dbLeads[domain] || {}).certSeen || null })), true);
  showCheckLimit();
}));

$('#stopBtn').addEventListener('click', () => {
  if (!busy) return;
  stopRequested = true;
  if (jobCtrl) jobCtrl.abort();               // cancels every request immediately
  $('#stopBtn').disabled = true;
  $('#progressText').textContent = 'Stopping…';
});

$('#exportBtn').addEventListener('click', exportCSV);

$('#clearBtn').addEventListener('click', () => {
  if (!confirm('Delete your manually checked leads, statuses and hidden list from this browser? (The shared database is not affected.)')) return;
  leads = {};
  checked.clear();
  hidden.clear();
  Object.keys(statusMap).forEach((k) => delete statusMap[k]);
  saveLeads(); saveStatus(); saveHidden(); saveJSON(CHECKED_KEY, []);
  render();
});

// Niche box: remembered between visits; filters the list as you type
try { $('#niche').value = localStorage.getItem('storescout_niche') || ''; } catch { /* ignore */ }
let nicheTimer = null;
$('#niche').addEventListener('input', () => {
  try { localStorage.setItem('storescout_niche', $('#niche').value); } catch { /* ignore */ }
  clearTimeout(nicheTimer);
  nicheTimer = setTimeout(() => { render(); updateNicheHint(); }, 250);
});
function updateNicheHint() {
  const terms = D.nicheTerms($('#niche').value);
  $('#nicheHint').textContent = terms.length
    ? `Focusing on: ${terms.join(', ')}. Only matching stores are shown, and "Find & check" searches only this niche.`
    : 'Empty = all new stores. Type a niche (e.g. skincare, pet, jewelry) to focus on it only.';
}

$('#resetFilters').addEventListener('click', () => {
  $('#niche').value = '';
  try { localStorage.setItem('storescout_niche', ''); } catch { /* ignore */ }
  updateNicheHint();
  ['#fPlatform', '#fCountry', '#fCategory', '#fStatus'].forEach((s) => { $(s).value = ''; });
  $('#fAge').value = '0';
  selectedDay = '';
  if (dayCounts) { selectDay(''); }
  $('#search').value = '';
  $('#fMaxProducts').value = '';
  $('#fSocial').value = '';
  $('#fEmail').checked = false;
  $('#fPassword').checked = false;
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

['#search', '#fPlatform', '#fCountry', '#fCategory', '#fAge', '#fMaxProducts', '#fStatus', '#fSocial', '#fEmail', '#fPassword']
  .forEach((s) => $(s).addEventListener(s === '#search' || s === '#fMaxProducts' ? 'input' : 'change', render));

$('#dbMonths').addEventListener('change', loadDatabase);
$('#dayStrip').addEventListener('click', (e) => {
  const b = e.target.closest('.day');
  if (b && b.dataset.day !== undefined) selectDay(b.dataset.day);
});
$('#dayStrip').addEventListener('pointerdown', (e) => {
  const b = e.target.closest('.day');
  if (b && b.dataset.day && dayCounts && window.SS && window.SS.sb) fetchDay(b.dataset.day);
}, { passive: true });
$('#leadsBody').addEventListener('click', (e) => {
  if (e.target.closest('[data-more]')) { renderLimit += 60; render(); }
});
$('#dayPicker').addEventListener('change', (e) => selectDay(e.target.value));
$('#fAge').addEventListener('change', () => { if ($('#fAge').value !== '0') { selectedDay = ''; render(); } });

// Called by account.js once the visitor is allowed in ('open' when accounts are not set up)
window.startApp = function (mode) {
  appMode = mode;
  const member = mode === 'supabase' && window.SS.plan !== 'owner';
  document.body.classList.toggle('not-owner', member);
  document.body.classList.toggle('no-check', member && (window.SS_CONFIG || {}).checkForMembers === false);
  showCheckLimit();
  if (member) { dayCounts = {}; countsReady = false; document.querySelector('.day-title').textContent = 'PICK A DATE FOR YOUR LEADS'; }
  initSettingsForm();
  updateNicheHint();
  render();
  loadDatabase();
  hasOwnApi().then((ok) => {
    $('#fetchMode').textContent = ok ? 'Fetch helper: built-in ✓' : 'Fetch helper: public proxies';
    $('#fetchMode').classList.toggle('good', ok);
  });
};

document.addEventListener('click', (e) => {
  if (e.target.closest && e.target.closest('[data-upgrade]')) { e.preventDefault(); const b = $('#upgradeBtn'); if (b) b.click(); }
});
