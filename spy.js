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
  function compact(n, cur) {
    if (!isFinite(n)) return '';
    const a = Math.abs(n);
    const v = a >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : a >= 1e4 ? Math.round(n / 1e3) + 'K' : a >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K' : String(Math.round(n));
    let sym = '';
    try { if (cur && /^[A-Z]{3}$/.test(cur)) sym = new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(0).replace(/[0-9.,\s]/g, ''); } catch { sym = ''; }
    return (sym || (cur ? cur + ' ' : '')) + v;
  }
  const rnd = (n) => { const a = Math.abs(n); const step = a >= 1000 ? 100 : a >= 100 ? 10 : 1; return Math.round(n / step) * step; };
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

    // sales estimate: customer reviews on the top products, scaled by how many buyers usually leave one
    const estSet = (trending.length ? trending.slice(0, 5) : fresh.slice(0, 5).map((p) => card(p))).filter((p) => p.price > 0);
    const reviewPages = await Promise.all(estSet.map((p) => get(`${base}/products/${encodeURIComponent(p.handle)}`).then((x) => x.text || '').catch(() => '')));
    let reviewsTotal = 0, ordersLow = 0, ordersHigh = 0, revLow = 0, revHigh = 0, monLow = 0, monHigh = 0, monRevLow = 0, monRevHigh = 0, counted = 0;
    estSet.forEach((p, i) => {
      const t = reviewPages[i];
      const found = [...t.matchAll(/"(?:reviewCount|ratingCount)"\s*:\s*"?(\d{1,6})"?/g)].map((x) => Number(x[1])).concat([...t.matchAll(/data-number-of-reviews=["'](\d{1,6})["']/g)].map((x) => Number(x[1])));
      const n = found.length ? Math.max(...found) : 0;
      if (!n) return;
      counted++; reviewsTotal += n;
      const lo = n / 0.05, hi = n / 0.02;                              // 2% to 5% of buyers leave a review
      ordersLow += lo; ordersHigh += hi; revLow += lo * p.price; revHigh += hi * p.price;
      const pr = byHandle[p.handle]; const since = pr ? stamp(pr) : 0;
      const months = Math.max(1, (now - (since || now)) / (30 * DAY));
      monLow += lo / months; monHigh += hi / months; monRevLow += (lo * p.price) / months; monRevHigh += (hi * p.price) / months;
    });
    const estimate = counted ? { reviews: reviewsTotal, products: counted, ordersLow, ordersHigh, revLow, revHigh, monLow, monHigh, monRevLow, monRevHigh } : null;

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
    const demand = Math.round(Math.max(5, Math.min(100, score * 10)));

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

    const typeText = Object.keys(types).join(' ') + ' ' + products.slice(0, 60).map((p) => (Array.isArray(p.tags) ? p.tags.join(' ') : String(p.tags || ''))).join(' ');
    const category = D.classifyCategory([m.name, D.titleOf(html), D.metaContent ? D.metaContent(html, 'description') : '', typeText].join(' '), domain);
    const top = trending[0] || fresh[0] && card(fresh[0]) || null;
    return {
      estimate, category, adCount: paidAds.length, ads: paidAds, emailTools: sig.email, reviewTools: sig.reviews, topProduct: top ? top.title : '',
      domain, name: m.name || D.titleOf(html) || domain, platform, theme: D.detectTheme(html), currency: m.currency || '', country: m.country || D.countryFromDomain(domain),
      hasProducts: products.length > 0, productCount: products.length, capped: products.length >= 500,
      trending, bestSource: handles.length > 0, fresh, newest: newest.slice(0, 8).map((p) => card(p, { added: stamp(p) })), soldOut: soldOut.slice(0, 8).map((p) => card(p)), soldOutCount: soldOut.length,
      price: { min: prices.length ? Math.min(...prices) : 0, max: prices.length ? Math.max(...prices) : 0, med: median(prices) }, onSale: onSale.length, topTypes,
      apps, how, level, score, demand, perMonth, lastAdded: newest[0] ? stamp(newest[0]) : 0, password: /\/password|enter using password/i.test(html) && html.length < 20000,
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
      if (r.estimate) {
        const e = r.estimate;
        h += `<section class="spy-sec spy-est"><h3>Estimated sales <span class="spy-badge">Estimate</span></h3>
          <div class="spy-grid">
          <div class="spy-stat big"><b>${esc(compact(e.monRevLow, r.currency))} to ${esc(compact(e.monRevHigh, r.currency))}</b><span>per month, from the top ${e.products} product${e.products === 1 ? '' : 's'}</span></div>
          <div class="spy-stat big"><b>${rnd(e.monLow).toLocaleString()} to ${rnd(e.monHigh).toLocaleString()}</b><span>orders per month, top products</span></div>
          <div class="spy-stat"><b>${esc(compact(e.revLow, r.currency))} to ${esc(compact(e.revHigh, r.currency))}</b><span>since launch, top products</span></div>
          <div class="spy-stat"><b>${e.reviews.toLocaleString()}</b><span>customer reviews found</span></div></div>
          <p class="spy-fine"><b>How this is worked out:</b> Shopify does not share revenue, so this is an estimate, not a bank statement. We count the customer reviews on the store's top products. Roughly 2% to 5% of buyers leave a review, so each review points to about 20 to 50 orders. We multiply by the product price and divide by how long the product has been on sale. Real sales of the whole store are usually higher, because we only count the top products.</p></section>`;
      } else {
        h += `<section class="spy-sec spy-est"><h3>Estimated sales <span class="spy-badge">Estimate</span></h3><p class="spy-fine">This store does not show enough customer reviews on its top products for a reliable estimate. Use the activity level, sold-out products and new launches below instead.</p></section>`;
      }
      h += sec('How much are they selling?', `<div class="spy-grid">
        <div class="spy-stat spy-demand"><b>${r.demand}<small>/100</small></b><span>Demand score: ${esc(r.level)}</span><i class="spy-bar2"><u style="width:${r.demand}%"></u></i></div>
        <div class="spy-stat"><b>${r.soldOutCount}</b><span>products sold out (${Math.round((r.soldOutCount / Math.max(1, r.productCount)) * 100)}% of the shop)</span></div>
        <div class="spy-stat"><b>${r.fresh.length}</b><span>products added in 30 days</span></div>
        <div class="spy-stat"><b>${r.productCount}${r.capped ? '+' : ''}</b><span>products in total</span></div></div>
        <p class="spy-fine">Shopify keeps every store's revenue private, so nobody can read exact sales from outside. The demand score out of 100 is our own rating, built from these real signals: sold-out products, how often new products are added, and the marketing tools running. Last product added: ${r.lastAdded ? ago(r.lastAdded) : 'unknown'}.</p>`);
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


  /* ---------- Find winning products (reads recent stores of one niche) ---------- */
  async function scanStore(domain) {
    const base = `https://${domain}`;
    const [p1, best, meta] = await Promise.all([
      get(`${base}/products.json?limit=250&page=1`), get(`${base}/collections/all?sort_by=best-selling`), get(`${base}/meta.json`),
    ]);
    const products = (parse(p1.text) || {}).products || [];
    if (!products.length) return null;
    const m = parse(meta.text) || {};
    const byHandle = {}; products.forEach((p) => { byHandle[p.handle] = p; });
    const ranked = [];
    for (const x of (best.text || '').matchAll(/href=["'](?:https?:\/\/[^"'\/]+)?\/(?:collections\/[^"'\/]+\/)?products\/([a-z0-9][^"'?#\/]*)/gi)) {
      const h = decodeURIComponent(x[1]).toLowerCase();
      if (!ranked.includes(h)) ranked.push(h);
    }
    const now = Date.now();
    const out = [];
    products.forEach((p) => {
      const rank = ranked.indexOf(p.handle) + 1;                       // 0 = not in the top list
      const out_ = p.variants.length && p.variants.every((v) => v.available === false);
      const added = Date.parse(p.published_at || p.created_at || '') || 0;
      const fresh = added && now - added < 30 * DAY;
      const prices = p.variants.map((v) => Number(v.price) || 0).filter((x) => x > 0);
      let off = 0; p.variants.forEach((v) => { const c = Number(v.compare_at_price) || 0, pr = Number(v.price) || 0; if (c > pr && pr > 0) off = Math.max(off, Math.round((1 - pr / c) * 100)); });
      let pts = 0;
      if (rank && rank <= 10) pts += 11 - rank;
      if (out_) pts += 4;
      if (fresh) pts += 2;
      if (off) pts += 1;
      if (pts < 3) return;                                              // keep only products with a real signal
      out.push({ domain, name: m.name || domain, currency: m.currency || '', title: p.title, handle: p.handle, img: p.images && p.images[0] ? p.images[0].src : '', price: prices.length ? Math.min(...prices) : 0, off, rank: rank && rank <= 10 ? rank : 0, soldOut: out_, added: fresh ? added : 0, pts });
    });
    return out;
  }

  async function findWinners(category, say) {
    if (!window.SS || !window.SS.sb) throw new Error('Not available right now.');
    const { data, error } = await window.SS.sb.rpc('similar_stores', { p_category: category, p_exclude: '', p_limit: 12 });
    if (error) throw new Error(/Upgrade/i.test(error.message) ? 'This is for upgraded users.' : 'Could not load stores for this niche. Try again.');
    const stores = Array.isArray(data) ? data : [];
    if (!stores.length) throw new Error(`No ${category} stores in your list yet. Try another niche.`);
    const all = []; let done = 0, scanned = 0, next = 0;
    const worker = async () => {
      while (next < stores.length) {
        const s = stores[next++];
        try { const r = await scanStore(s.domain); if (r) { scanned++; all.push(...r); } } catch { /* skip this store */ }
        done++; say(`Scanning stores… ${done} of ${stores.length}`);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    const key = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const groups = new Map();
    for (const p of all) {
      const k = key(p.title);
      const g = groups.get(k) || { best: p, pts: 0, stores: new Set(), items: [] };
      g.pts += p.pts; g.stores.add(p.domain); g.items.push(p);
      if (p.pts > g.best.pts) g.best = p;
      groups.set(k, g);
    }
    const list = [...groups.values()].map((g) => ({ ...g.best, total: g.pts + (g.stores.size > 1 ? 3 * (g.stores.size - 1) : 0), seen: g.stores.size })).sort((a, b) => b.total - a.total).slice(0, 20);
    return { category, scanned, total: stores.length, list };
  }

  function renderWinners(w) {
    if (!w.list.length) return `<p class="spy-warn">We scanned ${w.scanned} stores but found no clear winners. Try another niche or run it again for a different set of stores.</p>`;
    const cards = w.list.map((p, i) => {
      const href = `https://${p.domain}/products/${encodeURIComponent(p.handle)}`;
      const tags = [p.rank ? `Best seller #${p.rank}` : '', p.soldOut ? 'Sold out' : '', p.added ? `Added ${ago(p.added)}` : '', p.seen > 1 ? `Seen in ${p.seen} stores` : ''].filter(Boolean);
      return `<div class="spy-prod spy-win"><a href="${esc(href)}" target="_blank" rel="noopener noreferrer" class="spy-winlink">
        <div class="spy-img">${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span>No image</span>'}<b class="spy-rank">${i + 1}</b></div>
        <div class="spy-pt">${esc(p.title)}</div>
        <div class="spy-pp">${esc(money(p.price, p.currency))}${p.off ? ` <em>${p.off}% off</em>` : ''}</div></a>
        <div class="spy-tagrow">${tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>
        <button type="button" class="btn small spy-spy" data-spy="${esc(p.domain)}">Spy on ${esc(p.name)}</button></div>`;
    }).join('');
    return `<section class="spy-sec"><h3>Winning products in ${esc(w.category)}</h3>
      <p class="spy-hint">We read ${w.scanned} recent ${esc(w.category)} stores and ranked the products by best-seller position, sold-out status, new launches and how many stores carry them.</p>
      <div class="spy-prods">${cards}</div></section>`;
  }

  async function runWinners() {
    const cat = $('#winCat').value, st = $('#spyStatus');
    if (!canSpy()) { open(); return; }
    if (!cat) { st.textContent = 'Choose a niche first.'; return; }
    const btn = $('#winGo'); btn.disabled = true; $('#winOut').innerHTML = ''; st.textContent = 'Finding stores…';
    try { const w = await findWinners(cat, (t) => { st.textContent = t; }); $('#winOut').innerHTML = renderWinners(w); st.textContent = ''; }
    catch (e) { st.textContent = e.message || 'Something went wrong. Try again.'; }
    btn.disabled = false;
  }

  function setTab(name) {
    document.querySelectorAll('.spy-tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
    $('#spyPanelStore').classList.toggle('hidden', name !== 'store');
    $('#spyPanelWin').classList.toggle('hidden', name !== 'win');
    $('#spyOut').classList.toggle('hidden', name !== 'store');
    $('#winOut').classList.toggle('hidden', name !== 'win');
    $('#spyStatus').textContent = '';
  }

  /* ---------- the page ---------- */
  let reports = [];            // stores added to the comparison (max 3)
  let lastMain = null;

  function open() {
    if (!visible()) return;
    $('#spyPage').classList.remove('hidden');
    document.body.classList.add('spy-open');
    const ok = canSpy();
    $('#spyLock').classList.toggle('hidden', ok);
    $('#spyForm').classList.toggle('hidden', !ok);
    $('#spyTabs').classList.toggle('hidden', !ok);
    $('#spyCta').classList.toggle('hidden', ok);
    if (ok) { const sel = $('#winCat'); if (sel && sel.options.length < 2 && D.categories) { D.categories.filter((c) => c !== 'General').forEach((c) => sel.add(new Option(c, c))); } setTab('store'); }
    else { $('#spyPanelStore').classList.add('hidden'); $('#spyPanelWin').classList.add('hidden'); }
    if (location.hash !== '#spy') history.pushState(null, '', '#spy');
    $('#spyPage').scrollTop = 0;
    if (ok) setTimeout(() => $('#spyInput').focus({ preventScroll: true }), 80);
  }
  function close() {
    $('#spyPage').classList.add('hidden');
    document.body.classList.remove('spy-open');
    if (location.hash === '#spy') history.pushState(null, '', location.pathname + location.search);
  }

  const cell = (v) => `<td>${v}</td>`;
  function compareTable() {
    if (reports.length < 2) return '';
    const row = (label, f) => `<tr><th scope="row">${label}</th>${reports.map((r) => cell(f(r))).join('')}</tr>`;
    return `<section class="spy-sec"><h3>Compare stores</h3><p class="spy-hint">Side by side, from their public pages.</p>
      <div class="spy-scroll"><table class="spy-table"><thead><tr><th></th>${reports.map((r) => `<th scope="col"><a href="https://${esc(r.domain)}" target="_blank" rel="noopener noreferrer">${esc(r.name)}</a><span>${esc(r.domain)}<button type="button" class="spy-rm" data-rm="${esc(r.domain)}" aria-label="Remove ${esc(r.domain)}">✕</button></span></th>`).join('')}</tr></thead><tbody>
      ${row('Platform and theme', (r) => esc(r.platform + (r.theme ? ' · ' + r.theme : '')))}
      ${row('Products', (r) => `${r.productCount}${r.capped ? '+' : ''}`)}
      ${row('Typical price', (r) => esc(money(r.price.med, r.currency)))}
      ${row('Price range', (r) => `${esc(money(r.price.min, r.currency))} to ${esc(money(r.price.max, r.currency))}`)}
      ${row('On sale', (r) => `${Math.round((r.onSale / Math.max(1, r.productCount)) * 100)}%`)}
      ${row('Added in 30 days', (r) => r.fresh.length)}
      ${row('Sold out', (r) => r.soldOutCount)}
      ${row('Demand score', (r) => `${r.demand}/100 (${esc(r.level)})`)}
      ${row('Ad channels', (r) => (r.ads.length ? esc(r.ads.join(', ')) : 'Not seen on home page'))}
      ${row('Email tool', (r) => (r.emailTools.length ? esc(r.emailTools.join(', ')) : 'Not seen on home page'))}
      ${row('Reviews tool', (r) => (r.reviewTools.length ? esc(r.reviewTools.join(', ')) : 'Not seen on home page'))}
      ${row('Top product', (r) => esc(r.topProduct || 'Not shared'))}
      </tbody></table></div></section>`;
  }

  async function loadSimilar(r) {
    const box = $('#spySimilar');
    if (!box) return;
    if (!r.category || r.category === 'General' || !(window.SS && window.SS.sb)) { box.remove(); return; }
    try {
      const { data, error } = await window.SS.sb.rpc('similar_stores', { p_category: r.category, p_exclude: r.domain, p_limit: 8 });
      if (error || !Array.isArray(data) || !data.length) { box.remove(); return; }
      box.innerHTML = `<h3>Similar stores to compare</h3><p class="spy-hint">Other ${esc(r.category)} stores from your StoreScout list. Tap Compare to read one and see it next to this store.</p>
        <div class="spy-sim">${data.map((s) => `<div class="spy-simcard"><b>${esc(s.name)}</b><a href="https://${esc(s.domain)}" target="_blank" rel="noopener noreferrer">${esc(s.domain)}</a><span>${esc(s.country || '')}</span><button type="button" class="btn small" data-cmp="${esc(s.domain)}">Compare</button></div>`).join('')}</div>`;
    } catch { box.remove(); }
  }

  function paint() {
    const out = $('#spyOut');
    if (!lastMain) { out.innerHTML = ''; return; }
    out.innerHTML = render(lastMain) + `<section class="spy-sec" id="spySimilar"></section>
      <section class="spy-sec"><h3>Add another store to compare</h3><div class="spy-form"><input id="spyCmpInput" type="text" placeholder="another-store.com" autocomplete="off" spellcheck="false"><button id="spyCmpGo" class="btn" type="button">Compare</button></div></section>
      <div id="spyCompare">${compareTable()}</div>`;
    loadSimilar(lastMain);
  }

  async function run(raw, asCompare) {
    const st = $('#spyStatus');
    const domain = typeof normalizeDomain === 'function' ? normalizeDomain(raw) : raw;
    if (!domain) { st.textContent = 'Paste a store link first.'; return; }
    if (!canSpy()) { open(); return; }
    if (asCompare && reports.some((x) => x.domain === domain)) { st.textContent = 'That store is already in the comparison.'; return; }
    document.querySelectorAll('#spyGo, #spyCmpGo, [data-cmp]').forEach((b) => { b.disabled = true; });
    st.textContent = 'Starting…';
    try {
      const r = await analyze(domain, (t) => { st.textContent = t; });
      if (asCompare && lastMain) {
        if (reports.length >= 3) reports.shift();
        if (!reports.some((x) => x.domain === lastMain.domain)) reports.unshift(lastMain);
        reports.push(r);
        $('#spyCompare').innerHTML = compareTable();
        $('#spyCompare').scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else { lastMain = r; reports = [r]; paint(); }
      st.textContent = '';
    } catch (e) { st.textContent = e.message || 'Something went wrong. Try again.'; }
    document.querySelectorAll('#spyGo, #spyCmpGo, [data-cmp]').forEach((b) => { b.disabled = false; });
  }

  document.addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('#spyBtn')) open();
    else if (t.closest('#spyBack')) close();
    else if (t.closest('.spy-tab')) setTab(t.closest('.spy-tab').dataset.tab);
    else if (t.closest('#winGo')) runWinners();
    else if (t.closest('[data-spy]')) { const d = t.closest('[data-spy]').dataset.spy; setTab('store'); $('#spyInput').value = d; run(d, false); window.scrollTo(0, 0); $('#spyPage').scrollTop = 0; }
    else if (t.closest('#spyGo')) run($('#spyInput').value, false);
    else if (t.closest('#spyCmpGo')) { run($('#spyCmpInput').value, true); }
    else if (t.closest('[data-cmp]')) run(t.closest('[data-cmp]').dataset.cmp, true);
    else if (t.closest('[data-rm]')) { const d = t.closest('[data-rm]').dataset.rm; reports = reports.filter((x) => x.domain !== d); $('#spyCompare').innerHTML = compareTable(); }
    else if (t.closest('.spy-upgrade')) { const u = $('#upgradeBtn'); if (u) u.click(); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'spyInput') run(e.target.value, false);
    if (e.key === 'Enter' && e.target.id === 'spyCmpInput') run(e.target.value, true);
  });
  addEventListener('popstate', () => { if (location.hash === '#spy') open(); else if (!$('#spyPage').classList.contains('hidden')) { $('#spyPage').classList.add('hidden'); document.body.classList.remove('spy-open'); } });
  setInterval(() => { const b = $('#spyBtn'); if (b) b.classList.toggle('hidden', !(window.SS && window.SS.plan) || !visible()); if (location.hash === '#spy' && window.SS && window.SS.plan && $('#spyPage').classList.contains('hidden')) open(); }, 1000);
})();
