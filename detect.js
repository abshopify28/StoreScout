/* StoreScout shared detection rules.
   Used by the website (loaded with <script>) and by the GitHub collector (Node).
   Everything here works on plain HTML text, no DOM needed. */
(function (root) {
  'use strict';

  const FREE_THEMES = ['dawn', 'refresh', 'sense', 'craft', 'studio', 'taste', 'crave', 'origin', 'colorblock',
    'ride', 'spotlight', 'publisher', 'trade', 'debut', 'brooklyn', 'minimal', 'simple', 'narrative', 'supply',
    'venture', 'boundless', 'express', 'horizon', 'tinker', 'heritage', 'atelier', 'pitch', 'savor', 'fabric',
    'dwell', 'vessel'];

  // Order matters: first match wins (WooCommerce before WordPress, etc.)
  const PLATFORMS = [
    ['Shopify', /cdn\.shopify\.com|Shopify\.shop\s*=|shopify-section|\.myshopify\.com|shopify-payment-button/i],
    ['WooCommerce', /woocommerce|wc-ajax|wc_add_to_cart/i],
    ['BigCommerce', /cdn\d*\.bigcommerce\.com|bigcommerce\.com\/s-/i],
    ['Wix', /static\.wixstatic\.com|wix-bolt|_wixCIDX|wixsite\.com/i],
    ['Squarespace', /static1\.squarespace\.com|squarespace-cdn\.com|Static\.SQUARESPACE_CONTEXT/i],
    ['Webflow', /data-wf-site|webflow\.js|website-files\.com/i],
    ['Ecwid', /app\.ecwid\.com|ecwid_script/i],
    ['PrestaShop', /prestashop/i],
    ['Magento', /Magento_|mage\/cookies|"Magento"/i],
    ['Shopware', /shopware/i],
    ['OpenCart', /catalog\/view\/theme|route=common\/home/i],
    ['Framer', /framerusercontent\.com|framer\.website/i],
    ['WordPress', /wp-content\/|wp-includes\//i],
  ];
  const ECOMMERCE = new Set(['Shopify', 'WooCommerce', 'BigCommerce', 'Ecwid', 'PrestaShop', 'Magento', 'Shopware', 'OpenCart']);

  const APP_SIGNATURES = [
    ['Klaviyo', /klaviyo\.com/i, 'email'], ['Omnisend', /omnisend\.com|omnisnippet/i, 'email'],
    ['Privy', /privy\.com/i, 'email'], ['Mailchimp', /chimpstatic\.com|list-manage\.com/i, 'email'],
    ['Shopify Forms', /shopify-forms|forms\.shopifyapps\.com/i, 'email'],
    ['Judge.me', /judge\.me|judgeme/i, 'reviews'], ['Loox', /loox\.io/i, 'reviews'],
    ['Yotpo', /yotpo\.com/i, 'reviews'], ['Okendo', /okendo\.io/i, 'reviews'], ['Stamped', /stamped\.io/i, 'reviews'],
    ['Gorgias', /gorgias\.chat|gorgias\.io/i, 'chat'], ['Tidio', /tidio\.co/i, 'chat'],
    ['Shopify Inbox', /shopify-chat|inbox\.shopify/i, 'chat'], ['WhatsApp chat', /wa\.me\/|api\.whatsapp\.com/i, 'chat'],
    ['ReCharge', /rechargecdn|rechargepayments/i, 'subscriptions'],
    ['PageFly', /pagefly/i, 'builder'], ['GemPages', /gempages/i, 'builder'],
    ['Shogun', /getshogun|shogun-frontend/i, 'builder'], ['Replo', /replo\.app/i, 'builder'],
    ['Elementor', /elementor/i, 'builder'],
    ['Meta Pixel', /connect\.facebook\.net|fbq\(/i, 'tracking'],
    ['Google Analytics/GTM', /googletagmanager\.com|google-analytics\.com/i, 'tracking'],
    ['TikTok Pixel', /analytics\.tiktok\.com/i, 'tracking'],
    ['PayPal', /paypal\.com\/sdk|paypalobjects/i, 'payments'], ['Klarna', /klarna/i, 'payments'],
    ['Afterpay', /afterpay|clearpay/i, 'payments'], ['Stripe', /js\.stripe\.com/i, 'payments'],
    ['Paystack', /paystack/i, 'payments'], ['Flutterwave', /flutterwave/i, 'payments'],
  ];

  const SOCIAL_PATTERNS = {
    Instagram: /https?:\/\/(?:www\.)?instagram\.com\/(?!p\/|reel\/|explore\/|shopify\b)[A-Za-z0-9_.]{2,}/gi,
    Facebook: /https?:\/\/(?:www\.|m\.)?facebook\.com\/(?!sharer|share|dialog|plugins|tr\b|shopify\b)[A-Za-z0-9_.-]{2,}/gi,
    TikTok: /https?:\/\/(?:www\.)?tiktok\.com\/@[A-Za-z0-9_.]{2,}/gi,
    X: /https?:\/\/(?:www\.)?(?:twitter|x)\.com\/(?!intent|share|home|shopify\b)[A-Za-z0-9_]{2,}/gi,
    Pinterest: /https?:\/\/(?:www\.)?pinterest\.[a-z.]+\/(?!pin\/)[A-Za-z0-9_]{2,}/gi,
    YouTube: /https?:\/\/(?:www\.)?youtube\.com\/(?:@|c\/|channel\/|user\/)[A-Za-z0-9_-]{2,}/gi,
    WhatsApp: /https?:\/\/(?:wa\.me|api\.whatsapp\.com\/send)[^"'\s<]*/gi,
  };

  // Category = the niche with the most keyword hits in name, title, description, domain and product types/tags
  const CATEGORIES = {
    'Fashion & Apparel': ['fashion', 'apparel', 'clothing', 'clothes', 'dress', 'dresses', 'shirt', 'tshirt', 't-shirt', 'hoodie', 'jeans', 'wear', 'outfit', 'streetwear', 'lingerie', 'swimwear', 'boutique', 'shoes', 'sneakers', 'footwear', 'bags', 'handbag', 'abaya', 'ankara', 'modest'],
    'Beauty & Skincare': ['beauty', 'skincare', 'skin', 'cosmetic', 'cosmetics', 'makeup', 'serum', 'lashes', 'lash', 'nails', 'glow', 'hair', 'wig', 'wigs', 'perfume', 'fragrance', 'lipstick', 'spa'],
    'Jewelry & Watches': ['jewelry', 'jewellery', 'necklace', 'ring', 'rings', 'bracelet', 'earring', 'earrings', 'gold', 'silver', 'diamond', 'watch', 'watches', 'pendant'],
    'Health & Wellness': ['health', 'wellness', 'supplement', 'supplements', 'vitamin', 'vitamins', 'herbal', 'organic', 'cbd', 'nutrition', 'detox', 'tea'],
    'Fitness & Sports': ['fitness', 'gym', 'workout', 'yoga', 'sport', 'sports', 'athletic', 'training', 'protein', 'running', 'cycling'],
    'Home & Decor': ['home', 'decor', 'furniture', 'interior', 'candle', 'candles', 'bedding', 'rug', 'lighting', 'lamp', 'living', 'wall art'],
    'Kitchen & Dining': ['kitchen', 'cookware', 'dining', 'utensil', 'bakeware', 'coffee', 'mug'],
    'Pets': ['pet', 'pets', 'dog', 'dogs', 'cat', 'cats', 'puppy', 'paw', 'paws', 'leash', 'aquarium'],
    'Baby & Kids': ['baby', 'babies', 'kids', 'kid', 'toddler', 'children', 'child', 'nursery', 'mom', 'mum', 'maternity'],
    'Toys & Games': ['toy', 'toys', 'game', 'games', 'puzzle', 'lego', 'plush', 'gaming'],
    'Electronics & Gadgets': ['electronics', 'gadget', 'gadgets', 'tech', 'phone', 'iphone', 'charger', 'headphones', 'earbuds', 'smart', 'led', 'camera', 'laptop', 'accessories'],
    'Food & Drink': ['food', 'snack', 'snacks', 'chocolate', 'sauce', 'spice', 'spices', 'drink', 'drinks', 'wine', 'juice', 'bakery', 'candy', 'groceries'],
    'Outdoor & Garden': ['outdoor', 'garden', 'camping', 'hiking', 'fishing', 'hunting', 'plant', 'plants', 'patio'],
    'Automotive': ['car', 'cars', 'auto', 'automotive', 'motorcycle', 'vehicle', 'tyre', 'tire'],
    'Art & Crafts': ['art', 'craft', 'crafts', 'handmade', 'print', 'prints', 'poster', 'posters', 'painting', 'sticker', 'stickers'],
    'Books & Stationery': ['book', 'books', 'stationery', 'journal', 'notebook', 'planner', 'pen'],
    'Gifts': ['gift', 'gifts', 'personalized', 'personalised', 'custom', 'hamper'],
  };

  // Country-code domain endings -> ISO country
  const TLD_COUNTRY = {
    uk: 'GB', ng: 'NG', za: 'ZA', ke: 'KE', gh: 'GH', ca: 'CA', au: 'AU', nz: 'NZ', ie: 'IE', de: 'DE', fr: 'FR',
    es: 'ES', it: 'IT', nl: 'NL', be: 'BE', ch: 'CH', at: 'AT', se: 'SE', no: 'NO', dk: 'DK', fi: 'FI', pl: 'PL',
    pt: 'PT', cz: 'CZ', gr: 'GR', ro: 'RO', hu: 'HU', in: 'IN', pk: 'PK', bd: 'BD', ae: 'AE', sa: 'SA', qa: 'QA',
    eg: 'EG', ma: 'MA', tr: 'TR', il: 'IL', jp: 'JP', kr: 'KR', cn: 'CN', hk: 'HK', sg: 'SG', my: 'MY', ph: 'PH',
    id: 'ID', th: 'TH', vn: 'VN', br: 'BR', mx: 'MX', ar: 'AR', cl: 'CL', co: '', us: 'US',
  };

  function decode(s) {
    return String(s || '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).trim();
  }

  function metaContent(html, prop) {
    const a = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)`, 'i'));
    const b = a || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop}["']`, 'i'));
    return b ? decode(b[1]) : '';
  }

  function titleOf(html) {
    const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return m ? decode(m[1]).replace(/\s+/g, ' ') : '';
  }

  function extractEmails(html) {
    const text = String(html || '').replace(/&#64;|&commat;|\[at\]|\(at\)/gi, '@');
    const found = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}/gi) || [];
    const bad = /\.(png|jpe?g|gif|webp|svg|css|js)$|@(sentry|example\.|domain\.|email\.|yourdomain|yourstore|shopify\.com|wixpress|sentry-next)|^(u00|x22)/i;
    return [...new Set(found.map((e) => e.toLowerCase()))].filter((e) => !bad.test(e)).slice(0, 5);
  }

  function extractSocials(html) {
    const out = {};
    for (const [name, re] of Object.entries(SOCIAL_PATTERNS)) {
      const m = String(html || '').match(re);
      if (m) out[name] = m[0].replace(/[.,]$/, '');
    }
    return out;
  }

  /* WhatsApp number from wa.me / api.whatsapp.com links (international format, digits only) */
  function extractWhatsApp(html) {
    const m = String(html || '').match(/(?:wa\.me\/|api\.whatsapp\.com\/send\/?\?(?:[^"'\s<]*&)?phone=|whatsapp:\/\/send\?phone=)\+?(\d{7,15})/i);
    return m ? m[1] : '';
  }

  /* Phone numbers from tel: links and structured data */
  function extractPhones(html) {
    const out = new Set();
    const add = (raw) => {
      const t = decode(raw).trim();
      const digits = t.replace(/\D/g, '');
      if (digits.length >= 7 && digits.length <= 15) out.add((t.startsWith('+') ? '+' : '') + digits);
    };
    const h = String(html || '');
    for (const m of h.matchAll(/href=["']tel:([^"']+)["']/gi)) add(m[1]);
    for (const m of h.matchAll(/"telephone"\s*:\s*"([^"]+)"/gi)) add(m[1]);
    return [...out].slice(0, 3);
  }

  /* Fill WhatsApp + phones on a lead from a page, without overwriting what we already have */
  function applyContacts(lead, html) {
    if (!lead.whatsapp) lead.whatsapp = extractWhatsApp(html);
    const phones = new Set([...(lead.phones || []), ...extractPhones(html)]);
    lead.phones = [...phones].slice(0, 3);
    if (!lead.emails || !lead.emails.length) lead.emails = extractEmails(html);
    if (!lead.socials || !Object.keys(lead.socials).length) lead.socials = extractSocials(html);
  }

  /* Best WhatsApp link for a lead: a real WhatsApp link, else an international phone number */
  function whatsappLink(lead) {
    if (lead.whatsapp) return { number: lead.whatsapp, url: `https://wa.me/${lead.whatsapp}`, confirmed: true };
    const intl = (lead.phones || []).find((p) => p.startsWith('+'));
    if (intl) return { number: intl.slice(1), url: `https://wa.me/${intl.slice(1)}`, confirmed: false };
    return null;
  }

  function detectTheme(html) {
    const b = html.match(/Shopify\.theme\s*=\s*(\{[\s\S]*?\});/);
    if (!b) return '';
    const s = b[1].match(/"schema_name"\s*:\s*"([^"]+)"/);
    const n = b[1].match(/"name"\s*:\s*"([^"]+)"/);
    return (s && s[1]) || (n && n[1]) || '';
  }

  function detectPlatform(html, shopifyMeta) {
    if (shopifyMeta && shopifyMeta.myshopify_domain) return 'Shopify';
    for (const [name, re] of PLATFORMS) if (re.test(html)) return name;
    return '';
  }

  function detectApps(html) {
    return APP_SIGNATURES.filter(([, re]) => re.test(html)).map(([name, , cat]) => ({ name, cat }));
  }

  function classifyCategory(text, domain) {
    const t = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ') + ' ';
    const d = String(domain || '').toLowerCase().split('.')[0];
    let best = '', bestScore = 0;
    for (const [cat, words] of Object.entries(CATEGORIES)) {
      let score = 0;
      for (const w of words) {
        if (t.includes(` ${w} `)) score += 2;
        else if (w.length >= 4 && d.includes(w.replace(/\s|-/g, ''))) score += 3;
      }
      if (score > bestScore) { best = cat; bestScore = score; }
    }
    return best || 'General';
  }

  function countryFromDomain(domain) {
    const parts = String(domain || '').toLowerCase().split('.');
    const tld = parts[parts.length - 1];
    return TLD_COUNTRY[tld] || '';
  }

  function countryFromHtml(html) {
    const sc = html.match(/Shopify\.country\s*=\s*"([A-Z]{2})"/);
    if (sc) return sc[1];
    const lang = html.match(/<html[^>]+lang=["'][a-z]{2}[-_]([A-Za-z]{2})["']/i);
    return lang ? lang[1].toUpperCase() : '';
  }

  const CURRENCY_COUNTRY = { USD: 'US', GBP: 'GB', CAD: 'CA', AUD: 'AU', NZD: 'NZ', NGN: 'NG', ZAR: 'ZA', INR: 'IN', KES: 'KE', GHS: 'GH', AED: 'AE', SAR: 'SA', SGD: 'SG', MYR: 'MY', PHP: 'PH', JPY: 'JP', BRL: 'BR', MXN: 'MX', SEK: 'SE', NOK: 'NO', DKK: 'DK', PLN: 'PL', CHF: 'CH', TRY: 'TR', EGP: 'EG', PKR: 'PK' };
  function countryFromCurrency(cur) { return CURRENCY_COUNTRY[cur] || ''; }

  function findGaps(l) {
    if (l.password) return ['Not live yet'];
    const cats = new Set((l.apps || []).map((a) => a.cat));
    const g = [];
    if (l.platform && l.platform !== 'Shopify' && l.platform !== 'Other') g.push(`On ${l.platform}`);
    if (l.platform === 'Shopify' && FREE_THEMES.includes((l.theme || '').toLowerCase())) g.push('Free theme');
    if (!cats.has('reviews')) g.push('No reviews app');
    if (!cats.has('email')) g.push('No email capture');
    if (!cats.has('tracking')) g.push('No pixel/analytics');
    if (l.products != null && l.products < 10) g.push('Few products');
    return g;
  }

  /* Build a lead from the homepage HTML (+ optional Shopify /meta.json). */
  function analyzeHome(domain, html, shopifyMeta) {
    html = String(html || '');
    const m = shopifyMeta && shopifyMeta.myshopify_domain ? shopifyMeta : null;
    const platform = detectPlatform(html, m);
    const title = titleOf(html);
    const description = (metaContent(html, 'description') || metaContent(html, 'og:description')).slice(0, 220);
    const name = (m && m.name) || metaContent(html, 'og:site_name') || title.split(/\s[|–—-]\s/)[0] || domain;
    return {
      domain,
      url: `https://${domain}`,
      platform: platform || 'Other',
      isShopify: platform === 'Shopify',
      password: platform === 'Shopify' && /template-password|password-page|action=["']\/password["']/i.test(html),
      name,
      title,
      description,
      myshopify: (m && m.myshopify_domain) || (html.match(/Shopify\.shop\s*=\s*["']([a-z0-9-]+\.myshopify\.com)/i) || [])[1] || '',
      country: (m && m.country) || countryFromHtml(html) || countryFromDomain(domain) || countryFromCurrency((m && m.currency) || (html.match(/Shopify\.currency\s*=\s*\{\s*"active"\s*:\s*"([A-Z]{3})"/) || [])[1] || ''),
      city: (m && m.city) || '',
      currency: (m && m.currency) || (html.match(/Shopify\.currency\s*=\s*\{\s*"active"\s*:\s*"([A-Z]{3})"/) || [])[1] || '',
      products: m && Number.isFinite(m.published_products_count) ? m.published_products_count : null,
      priceMin: null, priceMax: null, estLaunch: null, lastProduct: null, registered: null,
      theme: platform === 'Shopify' ? detectTheme(html) : '',
      apps: detectApps(html),
      socials: extractSocials(html),
      emails: extractEmails(html),
      whatsapp: extractWhatsApp(html),
      phones: extractPhones(html),
      category: classifyCategory(`${name} ${title} ${description}`, domain),
      productWords: '',
      gaps: [],
    };
  }

  /* Add data from Shopify /products.json */
  function applyProducts(lead, pj) {
    if (!pj || !Array.isArray(pj.products)) return;
    const ps = pj.products;
    if (lead.products == null) lead.products = ps.length;
    const created = ps.map((p) => Date.parse(p.created_at)).filter(Boolean);
    const published = ps.map((p) => Date.parse(p.published_at)).filter(Boolean);
    const prices = ps.flatMap((p) => (p.variants || []).map((v) => parseFloat(v.price))).filter((n) => n > 0);
    if (created.length) lead.estLaunch = Math.min(...created);
    if (published.length) lead.lastProduct = Math.max(...published);
    if (prices.length) { lead.priceMin = Math.min(...prices); lead.priceMax = Math.max(...prices); }
    const words = ps.slice(0, 60).map((p) => `${p.product_type || ''} ${(Array.isArray(p.tags) ? p.tags.join(' ') : p.tags || '')} ${p.title || ''}`).join(' ');
    const cat = classifyCategory(`${lead.name} ${lead.title} ${lead.description} ${words}`, lead.domain);
    if (cat !== 'General') lead.category = cat;
    // keep a short list of product words so niche searches can match on what the store sells
    const uniq = [...new Set(words.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((w) => w.length > 2))];
    lead.productWords = uniq.slice(0, 80).join(' ');
  }

  /* Best launch date for a store: the newer of domain registration and first product
     (an old domain with a brand-new store counts as new), else when its SSL appeared. */
  function launchInfo(l) {
    const reg = l.registered || 0, prod = l.estLaunch || 0;
    if (reg || prod) return reg >= prod ? { ts: reg, src: 'domain registered' } : { ts: prod, src: 'first product' };
    if (l.certSeen) return { ts: l.certSeen, src: 'SSL issued' };
    if (l.firstSeen) return { ts: l.firstSeen, src: 'first seen' };
    return { ts: null, src: '' };
  }

  /* Niche matching: does this store fit any of the keywords?
     Matches name, domain, title, description, product words, and the category a keyword belongs to. */
  function nicheTerms(input) {
    return String(input || '').toLowerCase().split(',').map((s) => s.replace(/%/g, '').trim()).filter(Boolean);
  }
  function matchesNiche(l, terms) {
    if (!terms.length) return true;
    const hay = `${l.name || ''} ${l.domain || ''} ${l.title || ''} ${l.description || ''} ${l.productWords || ''} ${l.category || ''}`.toLowerCase();
    return terms.some((t) => {
      if (hay.includes(t) || hay.includes(t.replace(/\s+/g, ''))) return true;
      const cats = Object.entries(CATEGORIES).filter(([c, words]) => c.toLowerCase().includes(t) || words.includes(t)).map(([c]) => c);
      return cats.includes(l.category);
    });
  }

  function rdapRegistration(json) {
    const ev = json && Array.isArray(json.events) && json.events.find((e) => e.eventAction === 'registration');
    return ev && ev.eventDate ? Date.parse(ev.eventDate) || null : null;
  }

  // Pages worth checking for an email when the homepage has none
  const CONTACT_PATHS = {
    Shopify: ['/pages/contact', '/policies/contact-information', '/policies/privacy-policy'],
    default: ['/contact', '/contact-us', '/pages/contact'],
  };

  const api = {
    FREE_THEMES, PLATFORMS, ECOMMERCE, APP_SIGNATURES, CATEGORIES, CONTACT_PATHS,
    decode, metaContent, titleOf, extractEmails, extractSocials, detectTheme, detectPlatform, detectApps,
    classifyCategory, countryFromDomain, findGaps, analyzeHome, applyProducts, rdapRegistration,
    launchInfo, nicheTerms, matchesNiche, extractWhatsApp, extractPhones, applyContacts, whatsappLink,
    categories: Object.keys(CATEGORIES).concat('General'),
    platforms: PLATFORMS.map((p) => p[0]).concat('Other'),
  };
  root.StoreDetect = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
