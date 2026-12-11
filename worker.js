// StoreScout on Cloudflare Workers: serves the website files and the two small API helpers.
// (On Cloudflare Pages the same helpers run from the functions/ folder instead.)
import { onRequest as fetchHelper } from './functions/api/fetch.js';
import { onRequestPost as paystackVerify } from './functions/api/paystack-verify.js';

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/fetch') return fetchHelper({ request, env, ctx });
    if (pathname === '/api/paystack-verify') {
      if (request.method === 'POST') return paystackVerify({ request, env, ctx });
      return new Response(JSON.stringify({ error: 'Use POST' }), { status: 405, headers: { 'content-type': 'application/json' } });
    }
    return env.ASSETS.fetch(request); // index.html, style.css, script.js, images…
  },
};
