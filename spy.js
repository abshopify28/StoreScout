/* Spy on a store: what a Shopify store sells, what is trending there and how it gets sales.
   Uses only public storefront pages. Exact revenue is NOT public, so we show real signals instead. */
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const D = window.StoreDetect;
  const DAY = 86400000;
  const canSpy = () => { const p = window.SS && window.SS.plan; return p === 'owner' || p === 'pro'; };
  const visible = () => (window.SS && window.SS.plan === 'owner') || (window.SS_CONFIG || {}).spyForMembers !== false;

  const get = (url) => fetchText(url, { tool: 'spy', timeout: 25000 });
  const parse = (t) => { try { return JSON.parse(t); } catch { return null; } };
  const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  function money(n, cur) {
    if (!isFinite(n)) return '';
    try { if (cur && /^[A-Z]{3}$/.test(cur)) return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: n % 1 ? 2 : 0 }).format(n); } catch { /* fall through */ }
    return (cur ? cur + ' ' : '') + (n % 1 ? n.toFixed(2) : n);
  }
  const ago = (ts) => { const d = Math.floor((Date.now() - ts) / DAY); return d < 1 ? 'today' : d === 1 ? 'yesterday' : d < 60 ? `${d} days ago` : `${Math.round(d / 30)} months ago`; };

  async function analyze(domain, say) {
    const base = `https://${domain}`;
    say('Opening the store…');
    const home = await get(`${base}/`);
    if (!home.text) throw new Error(home.blocked ? home.error : `Could not open ${domain}. Check the link and try again.`);
    const html = home.text;
    const platform = /cdn\.shopify\.com|Shopify\.theme/i.test(html) ? 'Shopify' : (D.detectPlatform(html, null) || 'Unknown');
    say('Reading products and best sellers…');
    const [p1, p2, best, meta, ship] = await Promise.all([
      get(`${base}/products.json?limit=250&page=1`), get(`${base}/products.json?limit=250&page=2`),
      get(`${base}/collections/all?sort_by=best-selling`), get(`${base}/meta.json`), get(`${base}/policies/shipping-policy`),
    ]);
    if (p1.blocked) throw new Error(p1.error);
    const products = [].concat((parse(p1.text) || {}).products || [], (parse(p2.text) || {}).products || []);
    const m = parse(meta.text) || {};
    const byHandle = {}; products.forEach((p) => { byHandle[p.handle] = p; });

    // best sellers: the order of the shop's own "best selling" sort
    const handles = [];
    for (const x of (best.text || '').matchAll(/href=["'](?:https?:\/\/[^"'\/]+)?\/(?:collections\/[^"'\/]+\/)?products\/([a-z0-9][^"'?#\/]*)/gi)) {
      const h = decodeURIComponent(x[1]).toLowerCase();
      if (!handles.includes(h)) handles.push(h);
    }
    const priceOf = (p) => Math.min(...p.variants.map((v) => Number(v.price) || 0).filter((x) => x > 0), Infinity);
    const wasOf = (p) => { let r = 0; for (const v of p.variants) { const c = Number(v.compare_at_price) || 0, pr = Number(v.price) || 0; if (c > pr && pr > 0) r = Math.max(r, Math.round((1 - pr / c) * 100)); } return r; };
    const card = (p, extra = {}) => ({ title: p.title, handle: p.handle, img: p.images && p.images[0] ? p.images[0].src : '', price: priceOf(p), off: wasOf(p), type: p.product_type || '', soldOut: p.variants.every((v) => v.available === false), ...extra });

    const trending = [];
    for (const h of handles) { const p = byHandle[h]; if (p && trending.length < 10) trending.push(card(p, { rank: trending.length + 1 })); }

    const now = Date.now();
    const stamp = (p) => Date.parse(p.published_at || p.created_at || '') || 0;
    const fresh = products.filter((p) => now - stamp(p) < 30 * DAY).sort((a, b) => stamp(b) - stamp(a));
    const newest = [...products].sort((a, b) => stamp(b) - stamp(a));
    const soldOut = products.filter((p) => p.variants.length && p.variants.every((v) => v.available === false));
    const prices = products.map(priceOf).filter(isFinite);
    const onSale = products.filter((p) => wasOf(p) > 0);
    const types = {}; products.forEach((p) => { if (p.product_type) types[p.product_type] = (types[p.product_type] || 0) + 1; });
    const topTypes = Object.entries(types).sort((a, b) => b[1] - a[1]).slice(0, 5);

    // marketing signals
    const apps = D.detectApps(html);
    const has = (re) => re.test(html);
    const cat = (c) => apps.filter((a) => a.cat === c).map((a) => a.name);
    const sig = {
      meta: has(/connect\.facebook\.net|fbq\(/i), tiktok: has(/analytics\.tiktok\.com|ttq\.load/i), google: has(/googletagmanager\.com|google-analytics\.com/i),
      gads: has(/AW-\d{6,}|googleads\.g\.doubleclick/i), pinterest: has(/pintrk|s\.pinimg\.com\/ct/i), snap: has(/snaptr|sc-static\.net/i),
      email: cat('email'), reviews: cat('reviews'), chat: cat('chat'), subs: cat('subscriptions'),
      loyalty: has(/smile\.io|loyaltylion|swellrewards|rewards? program|earn points/i), upsell: has(/reconvert|zipify|frequently bought|upsell|cross-?sell|bundle/i),
      urgency: has(/countdown|only \d+ left|selling fast|limited stock|hurry/i), popup: has(/popup|pop-up|spin.?to.?win|wheel/i),
      shipping: (html.match(/free (?:worldwide |standard |express )?(?:shipping|delivery)(?: on orders (?:over|above) [^\s<]{1,10})?/i) || [])[0] || '',
      discount: (html.match(/\d{1,2}% off|use code [A-Z0-9]{3,}/i) || [])[0] || '',
      shoppay: has(/shop-?pay/i), bnpl: ['Klarna', 'Afterpay'].filter((n) => has(new RegExp(n, 'i'))),
      social: Object.keys(D.extractSocials(html) || {}),
    };
    const paidAds = [sig.meta && 'Meta (Facebook/Instagram)', sig.tiktok && 'TikTok', sig.gads && 'Google Ads', sig.pinterest && 'Pinterest', sig.snap && 'Snapchat'].filter(Boolean);

    // activity (our own rating, not revenue)
    const perMonth = fresh.length;
    let score = 0;
    score += Math.min(3, perMonth / 5); score += Math.min(3, soldOut.length / Math.max(3, products.length * 0.05));
    score += Math.min(2, paidAds.length); score += Math.min(1, (sig.email.length + sig.reviews.length) / 2); score += handles.length ? 1 : 0;
    const level = score >= 7 ? 'High' : score >= 4 ? 'Medium' : 'Low';

    const how = [];
    if (paidAds.length) how.push(`Ad tracking is installed for ${paidAds.join(', ')}. Stores that install these usually run, or plan to run, paid ads there.`);
    if (sig.email.length) how.push(`Collects emails with ${sig.email.join(', ')}, so they can sell again to past visitors.`);
    if (sig.reviews.length) how.push(`Shows customer reviews (${sig.reviews.join(', ')}), which builds trust at checkout.`);
    if (sig.subs.length) how.push(`Offers subscriptions (${sig.subs.join(', ')}) for repeat revenue.`);
    if (sig.upsell) how.push('Uses bundles or upsell offers to raise the order value.');
    if (sig.loyalty) how.push('Has a rewards or points programme to bring buyers back.');
    if (sig.urgency) how.push('Uses urgency such as countdowns or low-stock messages.');
    if (sig.shipping) how.push(`Promotes shipping: "${sig.shipping.trim().slice(0, 60)}".`);
    if (sig.discount) how.push(`Promotes a discount: "${sig.discount.trim().slice(0, 60)}".`);
    if (sig.bnpl.length) how.push(`Offers buy-now-pay-later (${sig.bnpl.join(', ')}).`);
    if (sig.shoppay) how.push('Supports Shop Pay for faster checkout.');
    if (sig.chat.length) how.push(`Has live chat or WhatsApp (${sig.chat.join(', ')}) to answer buyers quickly.`);
    if (sig.social.length) how.push(`Active on ${sig.social.join(', ')}.`);
    if (onSale.length) how.push(`${Math.round((onSale.length / Math.max(1, products.length)) * 100)}% of products are shown on sale with a crossed-out price.`);

    return {
      domain, name: m.name || D.titleOf(html) || domain, platform, theme: D.detectTheme(html), currency: m.currency || '', country: m.country || D.countryFromDomain(domain),
      hasProducts: products.length > 0, productCount: products.length, capped: products.length >= 500,
      trending, bestSource: handles.length > 0, fresh, newest: newest.slice(0, 8).map((p) => card(p, { added: stamp(p) })), soldOut: soldOut.slice(0, 8).map((p) => card(p)), soldOutCount: soldOut.length,
      price: { min: prices.length ? Math.min(...prices) : 0, max: prices.length ? Math.max(...prices) : 0, med: median(prices) }, onSale: onSale.length, topTypes,
      apps, how, level, score, perMonth, lastAdded: newest[0] ? stamp(newest[0]) : 0, password: /\/password|enter using password/i.test(html) && html.length < 20000,
    };
  }

  function productCard(p, r, note) {
    const href = `https://${r.domain}/products/${encodeURIComponent(p.handle)}`;
    return `<a class="spy-prod" href="${esc(href)}" target="_blank" rel="noopener noreferrer">
      <div class="spy-img">${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span>No image</span>'}${p.rank ? `<b class="spy-rank">#${p.rank}</b>` : ''}</div>
      <div class="spy-pt">${esc(p.title)}</div>
      <div class="spy-pp">${esc(money(p.price, r.currency))}${p.off ? ` <em>${p.off}% off</em>` : ''}</div>
      ${note ? `<div class="spy-note">${esc(note)}</div>` : ''}</a>`;
  }

  function render(r) {
    const sec = (title, body, hint) => `<section class="spy-sec"><h3>${title}</h3>${hint ? `<p class="spy-hint">${hint}</p>` : ''}${body}</section>`;
    let h = `<div class="spy-head"><div><h2>${esc(r.name)}</h2><a href="https://${esc(r.domain)}" target="_blank" rel="noopener noreferrer">${esc(r.domain)}</a></div>
      <div class="spy-tags"><span>${esc(r.platform)}</span>${r.theme ? `<span>Theme: ${esc(r.theme)}</span>` : ''}${r.country ? `<span>${esc(r.country)}</span>` : ''}${r.currency ? `<span>${esc(r.currency)}</span>` : ''}</div></div>`;
    if (r.password) h += '<p class="spy-warn">This store is behind a password page, so it may not be open to buyers yet.</p>';
    if (!r.hasProducts) {
      h += `<p class="spy-warn">${r.platform === 'Shopify' ? 'This store does not share its product list.' : 'Product details are only available for Shopify stores.'} Here is what we could see on the home page.</p>`;
    } else {
      h += sec('How much are they selling?', `<div class="spy-grid">
        <div class="spy-stat"><b>${esc(r.level)}</b><span>Activity level (our rating)</span></div>
        <div class="spy-stat"><b>${r.soldOutCount}</b><span>products sold out</span></div>
        <div class="spy-stat"><b>${r.fresh.length}</b><span>products added in 30 days</span></div>
        <div class="spy-stat"><b>${r.productCount}${r.capped ? '+' : ''}</b><span>products in total</span></div></div>
        <p class="spy-fine">Shopify keeps every store's revenue private, so nobody can read exact sales from outside. These are real signals that point to how busy the store is: sold-out products, how often new products are added, and the marketing tools running. Last product added: ${r.lastAdded ? ago(r.lastAdded) : 'unknown'}.</p>`);
      h += sec('Trending products', r.trending.length ? `<div class="spy-prods">${r.trending.map((p) => productCard(p, r)).join('')}</div>` : '<p class="spy-fine">This store does not share its best-selling order. See the newest and sold-out products below instead.</p>',
        r.trending.length ? 'In the order the store itself ranks them by best selling.' : '');
      if (r.soldOut.length) h += sec('Sold-out products', `<div class="spy-prods">${r.soldOut.map((p) => productCard(p, r, 'Sold out')).join('')}</div>`, 'Products that ran out are often the ones customers wanted most.');
      h += sec('Newest products', `<div class="spy-prods">${r.newest.map((p) => productCard(p, r, `Added ${ago(p.added)}`)).join('')}</div>`, 'What they are testing right now.');
      h += sec('Prices and offers', `<div class="spy-grid">
        <div class="spy-stat"><b>${esc(money(r.price.min, r.currency))} to ${esc(money(r.price.max, r.currency))}</b><span>price range</span></div>
        <div class="spy-stat"><b>${esc(money(r.price.med, r.currency))}</b><span>typical price</span></div>
        <div class="spy-stat"><b>${Math.round((r.onSale / Math.max(1, r.productCount)) * 100)}%</b><span>of products on sale</span></div></div>
        ${r.topTypes.length ? `<p class="spy-fine">Main product types: ${r.topTypes.map((t) => `${esc(t[0])} (${t[1]})`).join(', ')}.</p>` : ''}`);
    }
    h += sec('How they get sales', r.how.length ? `<ul class="spy-how">${r.how.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="spy-fine">We could not see any marketing tools on the home page.</p>',
      'Read from what is installed on their home page.');
    if (r.apps.length) h += sec('Apps and tools found', `<div class="spy-tags">${r.apps.map((a) => `<span>${esc(a.name)}</span>`).join('')}</div>`);
    return h;
  }

  function open() {
    if (!visible()) return;
    $('#spyView').classList.remove('hidden');
    const ok = canSpy();
    $('#spyLock').classList.toggle('hidden', ok);
    $('#spyBody').classList.toggle('hidden', !ok);
    if (ok) setTimeout(() => $('#spyInput').focus(), 50);
  }
  const close = () => $('#spyView').classList.add('hidden');

  async function go() {
    const raw = $('#spyInput').value.trim();
    const domain = typeof normalizeDomain === 'function' ? normalizeDomain(raw) : raw;
    const out = $('#spyOut'), st = $('#spyStatus');
    if (!domain) { st.textContent = 'Paste a store link first.'; return; }
    if (!canSpy()) { open(); return; }
    $('#spyGo').disabled = true; out.innerHTML = ''; st.textContent = 'Starting…';
    try {
      const r = await analyze(domain, (t) => { st.textContent = t; });
      out.innerHTML = render(r); st.textContent = '';
    } catch (e) { st.textContent = e.message || 'Something went wrong. Try again.'; }
    $('#spyGo').disabled = false;
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('#spyBtn')) open();
    else if (e.target.closest('#spyClose') || e.target.id === 'spyView') close();
    else if (e.target.closest('#spyGo')) go();
    else if (e.target.closest('#spyUpgrade')) { close(); const u = $('#upgradeBtn'); if (u) u.click(); }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'spyInput') go(); if (e.key === 'Escape') close(); });
  setInterval(() => { const b = $('#spyBtn'); if (b) b.classList.toggle('hidden', !(window.SS && window.SS.plan) || !visible()); }, 1000);
})();
