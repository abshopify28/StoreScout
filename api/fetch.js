// StoreScout fetch helper — runs as a free Vercel serverless function at /api/fetch
// Browsers can't read other websites directly (CORS), so the page asks this
// function to fetch a store page for it. Only the few paths the app needs are allowed.

const ALLOWED_PATHS = new Set([
  '/', '/meta.json', '/products.json',
  '/pages/contact', '/pages/contact-us', '/contact', '/contact-us',
  '/policies/contact-information', '/policies/privacy-policy',
]);
const ALLOWED_HOSTS = new Set(['crt.sh', 'rdap.org']);
const MAX_BYTES = 3 * 1024 * 1024;

function isPrivateHost(host) {
  return /^(localhost|.*\.local|.*\.internal)$/i.test(host)
    || /^\d+\.\d+\.\d+\.\d+$/.test(host)   // raw IPs
    || host.includes(':');                  // IPv6
}

module.exports = async function handler(req, res) {
  res.setHeader('x-storescout', '1');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'x-storescout, x-target-status');

  if (req.query.ping) return res.status(200).json({ ok: true });

  let target;
  try { target = new URL(String(req.query.url || '')); } catch { return res.status(400).send('Bad url'); }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return res.status(400).send('Bad protocol');
  if (isPrivateHost(target.hostname)) return res.status(403).send('Host not allowed');
  if (!ALLOWED_HOSTS.has(target.hostname) && !ALLOWED_PATHS.has(target.pathname)) {
    return res.status(403).send('Path not allowed');
  }

  const ctrl = new AbortController();
  const timeout = target.hostname === 'crt.sh' ? 55000 : 15000;
  const timer = setTimeout(() => ctrl.abort(), timeout);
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
    res.setHeader('x-target-status', String(r.status));
    res.setHeader('content-type', r.headers.get('content-type') || 'text/plain; charset=utf-8');
    res.setHeader('cache-control', 's-maxage=600');
    return res.status(r.status).send(body);
  } catch (e) {
    res.setHeader('x-target-status', '0');
    return res.status(502).send(e.name === 'AbortError' ? 'Timeout' : 'Could not reach site');
  } finally {
    clearTimeout(timer);
  }
};

module.exports.config = { maxDuration: 60 };
