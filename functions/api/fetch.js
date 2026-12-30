// StoreScout fetch helper for Cloudflare Pages (free plan allows paid apps).
// Same job as api/fetch.js on Vercel: fetch a store page for the browser.
// Cloudflare runs this automatically at /api/fetch when the repo is deployed with Pages.

const ALLOWED_PATHS = new Set([
  '/', '/meta.json', '/products.json',
  '/collections/all', '/policies/shipping-policy',
  '/pages/contact', '/pages/contact-us', '/contact', '/contact-us',
  '/policies/contact-information', '/policies/privacy-policy',
]);
const ALLOWED_HOSTS = new Set(['crt.sh', 'rdap.org']);
const MAX_BYTES = 3 * 1024 * 1024;

const isPrivateHost = (h) => /^(localhost|.*\.local|.*\.internal)$/i.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':');

const jsonRes = (obj, status, base) => new Response(JSON.stringify(obj), { status, headers: { ...base, 'x-target-status': String(status), 'content-type': 'application/json' } });

export async function onRequest({ request, env }) {
  const base = { 'x-storescout': '1', 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'x-storescout, x-target-status' };
  const u = new URL(request.url);
  if (u.searchParams.get('ping')) return new Response('{"ok":true}', { headers: { ...base, 'content-type': 'application/json' } });

  let target;
  try { target = new URL(u.searchParams.get('url') || ''); } catch { return new Response('Bad url', { status: 400, headers: base }); }
  if (!/^https?:$/.test(target.protocol)) return new Response('Bad protocol', { status: 400, headers: base });
  if (isPrivateHost(target.hostname)) return new Response('Host not allowed', { status: 403, headers: base });
  const spyProduct = u.searchParams.get('tool') === 'spy' && /^\/products\/[A-Za-z0-9_.%-]{1,150}$/.test(target.pathname);
  if (!ALLOWED_HOSTS.has(target.hostname) && !ALLOWED_PATHS.has(target.pathname) && !spyProduct) {
    return new Response('Path not allowed', { status: 403, headers: base });
  }


  // Sign-in and plan check. Skipped only when Supabase is not configured (public/open mode).
  if (env.SUPABASE_URL && env.SUPABASE_ANON_KEY && env.SUPABASE_SERVICE_KEY) {
    const SB = env.SUPABASE_URL.trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
    const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token) return jsonRes({ error: 'login', message: 'Please log in again.' }, 401, base);
    const ur = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` } });
    if (!ur.ok) return jsonRes({ error: 'login', message: 'Please log in again.' }, 401, base);
    const user = await ur.json();
    const isTool = !ALLOWED_HOSTS.has(target.hostname);
    const sk = String(env.SUPABASE_SERVICE_KEY);
    const cr = await fetch(`${SB}/rest/v1/rpc/consume_check`, {
      method: 'POST',
      headers: { apikey: sk, 'content-type': 'application/json', ...(sk.startsWith('eyJ') ? { Authorization: `Bearer ${sk}` } : {}) },
      body: JSON.stringify({ p_user: user.id, p_domain: isTool ? target.hostname.replace(/^www\./, '') : '' }),
    });
    const c = cr.ok ? await cr.json().catch(() => null) : null;
    if (!c) return jsonRes({ error: 'server', message: 'Could not verify your plan. Try again.' }, 503, base);
    if (u.searchParams.get('tool') === 'spy' && c.plan !== 'owner' && c.plan !== 'pro') return jsonRes({ error: 'plan', message: 'Spy on a store is for upgraded users.' }, 403, base);
    if (c.plan === 'none') return jsonRes({ error: 'plan', message: 'Your access has ended. Upgrade to continue.' }, 403, base);
    if (target.hostname === 'crt.sh') { if (c.plan !== 'owner') return jsonRes({ error: 'owner', message: 'Not allowed.' }, 403, base); }   // crt.sh discovery is for the owner only
    else if (isTool && !c.ok) return jsonRes({ error: 'quota', message: `You have used your ${c.limit || 15} free store checks for today.`, used: c.used, limit: c.limit }, 429, base);
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), target.hostname === 'crt.sh' ? 55000 : 15000);
  try {
    const r = await fetch(target.toString(), {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
      },
    });
    let body = await r.text();
    if (body.length > MAX_BYTES) body = body.slice(0, MAX_BYTES);
    return new Response(body, {
      status: r.status,
      headers: { ...base, 'x-target-status': String(r.status), 'content-type': r.headers.get('content-type') || 'text/plain; charset=utf-8', 'cache-control': 's-maxage=600' },
    });
  } catch (e) {
    return new Response(e.name === 'AbortError' ? 'Timeout' : 'Could not reach site', { status: 502, headers: { ...base, 'x-target-status': '0' } });
  } finally {
    clearTimeout(timer);
  }
}
