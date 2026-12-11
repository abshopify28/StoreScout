// StoreScout fetch helper for Cloudflare Pages (free plan allows paid apps).
// Same job as api/fetch.js on Vercel: fetch a store page for the browser.
// Cloudflare runs this automatically at /api/fetch when the repo is deployed with Pages.

const ALLOWED_PATHS = new Set([
  '/', '/meta.json', '/products.json',
  '/pages/contact', '/pages/contact-us', '/contact', '/contact-us',
  '/policies/contact-information', '/policies/privacy-policy',
]);
const ALLOWED_HOSTS = new Set(['crt.sh', 'rdap.org']);
const MAX_BYTES = 3 * 1024 * 1024;

const isPrivateHost = (h) => /^(localhost|.*\.local|.*\.internal)$/i.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':');

export async function onRequest({ request }) {
  const base = { 'x-storescout': '1', 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'x-storescout, x-target-status' };
  const u = new URL(request.url);
  if (u.searchParams.get('ping')) return new Response('{"ok":true}', { headers: { ...base, 'content-type': 'application/json' } });

  let target;
  try { target = new URL(u.searchParams.get('url') || ''); } catch { return new Response('Bad url', { status: 400, headers: base }); }
  if (!/^https?:$/.test(target.protocol)) return new Response('Bad protocol', { status: 400, headers: base });
  if (isPrivateHost(target.hostname)) return new Response('Host not allowed', { status: 403, headers: base });
  if (!ALLOWED_HOSTS.has(target.hostname) && !ALLOWED_PATHS.has(target.pathname)) {
    return new Response('Path not allowed', { status: 403, headers: base });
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
