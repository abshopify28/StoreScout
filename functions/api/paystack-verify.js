// StoreScout – confirm a Paystack card payment and unlock the account.
// Runs on Cloudflare Pages at /api/paystack-verify.
// Needs these Cloudflare environment variables (Settings → Variables and Secrets):
//   PAYSTACK_SECRET_KEY   sk_live_... (or sk_test_... while testing)
//   SUPABASE_URL          https://xxxx.supabase.co
//   SUPABASE_ANON_KEY     the anon / publishable key
//   SUPABASE_SERVICE_KEY  the service_role / secret key
//   PLAN_AMOUNT           price in cents: $25.00 = 2500
//   PLAN_CURRENCY         NGN
//   PLAN_AMOUNT_USD       optional, USD price in cents (default 2500). USD must be enabled on Paystack
//   PLAN_DAYS             days of access per payment, e.g. 30

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

export async function onRequestPost({ request, env }) {
  const need = ['PAYSTACK_SECRET_KEY', 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_KEY', 'PLAN_AMOUNT'];
  const missing = need.filter((k) => !env[k]);
  if (missing.length) return json({ ok: false, error: `Server not set up: missing ${missing.join(', ')}` }, 500);

  const SB = env.SUPABASE_URL.trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
  const amount = Number(env.PLAN_AMOUNT);
  const currency = (env.PLAN_CURRENCY || 'NGN').toUpperCase();
  const usdAmount = Number(env.PLAN_AMOUNT_USD || 2500);   // $25.00 in cents, accepted from visitors outside Nigeria
  const days = Number(env.PLAN_DAYS || 30);

  // 1. Who is paying? (the logged-in Supabase user)
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return json({ ok: false, error: 'Please log in again.' }, 401);
  const userRes = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` } });
  if (!userRes.ok) return json({ ok: false, error: 'Please log in again.' }, 401);
  const user = await userRes.json();

  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Bad request' }, 400); }
  const reference = String(body.reference || '').trim();
  if (!/^[A-Za-z0-9._=-]{6,100}$/.test(reference)) return json({ ok: false, error: 'Bad payment reference' }, 400);

  // 2. Ask Paystack if the payment really succeeded
  const pRes = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}` },
  });
  const p = await pRes.json().catch(() => null);
  const tx = p && p.data;
  if (!pRes.ok || !p || !p.status || !tx) return json({ ok: false, error: 'Could not confirm the payment with Paystack.' }, 400);
  if (tx.status !== 'success') return json({ ok: false, error: `Payment not completed (${tx.status}).` }, 400);
  if (!['card', 'bank_transfer', 'bank'].includes(tx.channel)) return json({ ok: false, error: 'This payment method is not accepted.' }, 400);
  const paidCur = String(tx.currency).toUpperCase();
  const okAmount = (paidCur === currency && Number(tx.amount) >= amount) || (paidCur === 'USD' && Number(tx.amount) >= usdAmount);
  if (!okAmount) return json({ ok: false, error: 'Payment amount does not match the price.' }, 400);
  const paidFor = (tx.metadata && tx.metadata.user_id) || '';
  if (paidFor && paidFor !== user.id) return json({ ok: false, error: 'This payment belongs to another account.' }, 400);

  // 3. Record the payment (once) and extend access
  const gRes = await fetch(`${SB}/rest/v1/rpc/grant_paid_access`, {
    method: 'POST',
    headers: { apikey: env.SUPABASE_SERVICE_KEY, 'content-type': 'application/json', ...(String(env.SUPABASE_SERVICE_KEY).startsWith('eyJ') ? { Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}` } : {}) },
    body: JSON.stringify({ target: user.id, add_days: days, ref: reference, paid_amount: Number(tx.amount), paid_currency: tx.currency, payer_email: user.email }),
  });
  if (!gRes.ok) {
    const t = await gRes.text();
    if (/duplicate key|already exists|23505/.test(t)) return json({ ok: false, error: 'This payment was already used.' }, 409);
    return json({ ok: false, error: 'Payment received but the account could not be updated. Please contact support.' }, 500);
  }
  const paidUntil = await gRes.json();
  return json({ ok: true, paid_until: paidUntil, days });
}

export async function onRequest() {
  return json({ ok: false, error: 'Use POST' }, 405);
}
