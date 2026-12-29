// GET /api/spy?store=example.com   (Cloudflare Pages Function)
// Env vars: SUPABASE_URL, SUPABASE_KEY (publishable), OWNER_EMAIL

const APPS = {
  "Meta (Facebook) Pixel": /connect\.facebook\.net|fbq\(/,
  "TikTok Pixel": /analytics\.tiktok\.com/,
  "Google Ads / Analytics": /googletagmanager\.com|gtag\(/,
  "Pinterest Tag": /pintrk\(/,
  "Klaviyo (email)": /klaviyo/i,
  "Omnisend (email)": /omnisend/i,
  "Judge.me (reviews)": /judge\.me|judgeme/i,
  "Loox (photo reviews)": /loox\.io/i,
  "Yotpo (reviews)": /yotpo/i,
  "Recharge (subscriptions)": /rechargecdn|rechargepayments/i,
  "Afterpay / Klarna": /afterpay\.com|klarna/i,
};

export function cleanDomain(input) {
  let url;
  try { url = new URL(/^https?:\/\//i.test(input) ? input : "https://" + input); }
  catch { return null; }
  const host = url.hostname.toLowerCase();
  // real domain names only: no IP addresses, localhost or internal names
  if (url.port || !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(host)) return null;
  if (/\.(local|internal|localhost)$/.test(host)) return null;
  return host;
}

async function get(url, hops = 0) {
  const res = await fetch(url, {
    redirect: "manual",
    headers: { "user-agent": "StoreScout/1.0" },
    signal: AbortSignal.timeout(10000),
  });
  const next = res.headers.get("location");
  if (res.status >= 300 && res.status < 400 && next && hops < 3) {
    const to = new URL(next, url);
    if (to.protocol !== "https:" || !cleanDomain(to.href)) throw new Error("Unsafe redirect");
    return get(to.href, hops + 1);
  }
  return res;
}

export function rankedHandles(html) {
  const start = html.indexOf("<main");
  const end = html.indexOf("</main>");
  const body = start >= 0 && end > start ? html.slice(start, end) : html;
  return [...new Set([...body.matchAll(/\/products\/([a-z0-9][a-z0-9_-]*)/gi)].map(m => m[1].toLowerCase()))];
}

export function analyse(products, homeHtml, bestHtml, now = Date.now()) {
  const byHandle = new Map(products.map(p => [p.handle.toLowerCase(), p]));
  const card = p => ({
    title: p.title,
    handle: p.handle,
    price: Number(p.variants?.[0]?.price ?? 0),
    image: p.images?.[0]?.src ?? null,
    listed: (p.published_at || p.created_at || "").slice(0, 10),
  });
  const prices = products.map(p => Number(p.variants?.[0]?.price)).filter(n => n > 0).sort((a, b) => a - b);
  const onSale = products.filter(p => p.variants?.some(v => Number(v.compare_at_price) > Number(v.price))).length;
  const fresh = products
    .filter(p => now - Date.parse(p.published_at || p.created_at) < 30 * 864e5)
    .sort((a, b) => Date.parse(b.published_at || b.created_at) - Date.parse(a.published_at || a.created_at));
  const bestSellers = rankedHandles(bestHtml).map(h => byHandle.get(h)).filter(Boolean).slice(0, 10).map(card);

  return {
    productCount: products.length,
    bestSellers,
    newProducts: fresh.slice(0, 10).map(card),
    newIn30Days: fresh.length,
    price: prices.length
      ? { min: prices[0], median: prices[Math.floor(prices.length / 2)], max: prices.at(-1) }
      : null,
    percentOnSale: products.length ? Math.round((onSale / products.length) * 100) : 0,
    marketingTools: Object.entries(APPS).filter(([, re]) => re.test(homeHtml)).map(([name]) => name),
    sales: null, // not public: never show a made-up figure
  };
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onRequestGet({ request, env }) {
  const auth = request.headers.get("authorization") || "";
  const who = await fetch(env.SUPABASE_URL + "/auth/v1/user", {
    headers: { apikey: env.SUPABASE_KEY, authorization: auth },
  });
  if (!who.ok) return json({ error: "Please log in." }, 401);
  const user = await who.json();
  // Owner only until this is connected to your paid-plan check
  if (!env.OWNER_EMAIL || user.email?.toLowerCase() !== env.OWNER_EMAIL.toLowerCase())
    return json({ error: "Spy is not open on your account yet." }, 403);

  const domain = cleanDomain(new URL(request.url).searchParams.get("store") || "");
  if (!domain) return json({ error: "Enter a store address like example.com" }, 400);

  try {
    const products = [];
    for (let page = 1; page <= 4; page++) {
      const res = await get(`https://${domain}/products.json?limit=250&page=${page}`);
      if (res.status === 429) return json({ error: "The store is limiting requests. Try again later." }, 429);
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (!Array.isArray(data?.products)) {
        if (page === 1) return json({ error: "Not a Shopify store, or its product list is private." }, 422);
        break;
      }
      products.push(...data.products);
      if (data.products.length < 250) break;
    }
    const text = async path => {
      const res = await get(`https://${domain}${path}`);
      return res.ok ? res.text() : "";
    };
    const [home, best] = await Promise.all([text("/"), text("/collections/all?sort_by=best-selling")]);
    return json({ store: domain, ...analyse(products, home, best) });
  } catch {
    return json({ error: "Could not reach that store." }, 502);
  }
}
