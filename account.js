'use strict';

/* =========================================================
   StoreScout accounts: sign up / log in, free trial, paid access,
   owner access and the owner's Admin panel. Uses Supabase.
   If config.js has no Supabase details, the app runs open (no accounts).
   ========================================================= */
(function () {
  const C = window.SS_CONFIG || {};
  const $ = (s) => document.querySelector(s);
  const show = (sel, on) => $(sel).classList.toggle('hidden', !on);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const DAYMS = 86400000;

  /* ---------- Support (Telegram) links ---------- */
  const tgRaw = 'https://t.me/Storescouts_bot';   // support link (set here, so config.js does not matter)
  const SUPPORT_URL = tgRaw
    ? (/^https?:\/\//i.test(tgRaw) ? tgRaw : 'https://t.me/' + tgRaw.replace(/^(t\.me\/|@)/i, ''))
    : '';
  document.querySelectorAll('.support-link').forEach((a) => {
    if (SUPPORT_URL) { a.href = SUPPORT_URL; a.classList.remove('hidden'); }
    else a.classList.add('hidden');
  });

  /* ---------- Open mode (no accounts configured) ---------- */
  if (!C.supabaseUrl || !C.supabaseAnonKey || !window.supabase) {
    if (C.supabaseUrl && !window.supabase) console.warn('Supabase library failed to load; running without accounts.');
    show('#appView', true);
    window.startApp('open');
    return;
  }

  // accept the URL with or without a trailing /rest/v1/
  const sbUrl = String(C.supabaseUrl).trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
  const sb = window.supabase.createClient(sbUrl, String(C.supabaseAnonKey).trim());
  window.SS = { sb };
  let started = false;
  let profile = null;
  let userEmail = '';

  /* ---------- Access rules (the database enforces the same rules) ---------- */
  function accessOf(p) {
    if (!p) return { ok: false, kind: 'none', label: 'Account not set up' };
    const now = Date.now();
    if (p.is_owner) return { ok: true, kind: 'owner', label: 'Owner' };
    if (p.paid_until && Date.parse(p.paid_until) > now) return { ok: true, kind: 'pro', label: `Pro · until ${fmt(p.paid_until)}` };
    if (p.trial_ends && Date.parse(p.trial_ends) > now) {
      const left = Math.ceil((Date.parse(p.trial_ends) - now) / DAYMS);
      return { ok: true, kind: 'trial', label: `Free trial · ${left} day${left === 1 ? '' : 's'} left` };
    }
    return { ok: false, kind: 'expired', label: 'Trial ended' };
  }

  async function loadProfile(userId) {
    for (let i = 0; i < 4; i++) {                 // the profile is created a moment after sign-up
      const { data } = await sb.from('profiles').select('*').eq('id', userId).maybeSingle();
      if (data) return data;
      await sleep(700);
    }
    return null;
  }

  /* ---------- Screens ---------- */
  function setAuthMode(mode) {
    const m = { login: ['Log in', 'Log in'], signup: ['Create your account', `Start free trial`], reset: ['Reset your password', 'Send reset link'], newpass: ['Choose a new password', 'Save new password'] }[mode];
    $('#authForm').dataset.mode = mode;
    $('#authTitle').textContent = m[0];
    $('#authSubmit').textContent = m[1];
    show('#authPassWrap', mode !== 'reset');
    show('#authEmailWrap', mode !== 'newpass');
    show('#authTabs', mode === 'login' || mode === 'signup');
    show('#forgotLink', mode === 'login');
    show('#backToLogin', mode === 'reset' || mode === 'newpass');
    $('#tabLogin').classList.toggle('on', mode === 'login');
    $('#tabSignup').classList.toggle('on', mode === 'signup');
    $('#authPass').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    authMsg('');
  }

  function authMsg(text, kind = '') {
    const el = $('#authMsg');
    el.textContent = text;
    el.className = `auth-msg ${kind}`;
  }

  function showLanding() {
    show('#appView', false); show('#paywallView', false); show('#adminView', false);
    show('#accountBox', false); show('#authView', false);
    show('#landingView', true); show('#navLogin', true); show('#navSignup', true); show('#landNav', true);
    document.querySelectorAll('[data-cfg]').forEach((el) => { const v = C[el.dataset.cfg]; if (v != null && v !== '') el.textContent = v; });
    const q = new URLSearchParams(location.search).get('auth');
    if (q === 'login' || q === 'signup') { history.replaceState(null, '', location.pathname); showAuth(q); return; }
    if (location.hash === '#pricing') setTimeout(() => { const p = document.getElementById('pricing'); if (p) p.scrollIntoView(); }, 50);
  }

  function showAuth(mode = 'login') {
    show('#landingView', false); show('#navLogin', false); show('#navSignup', false); show('#landNav', false);
    show('#appView', false);
    show('#paywallView', false);
    show('#adminView', false);
    show('#accountBox', false);
    show('#authView', true);
    setAuthMode(mode);
  }

  /* ---------- One device per account (newest login wins; owner exempt) ---------- */
  let registering = false, guardTimer = null;
  function deviceId() {
    try {
      let d = localStorage.getItem('ss_device');
      if (!d) { d = (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2)) + ''; localStorage.setItem('ss_device', d); }
      return d;
    } catch { return window.__ssDev || (window.__ssDev = Date.now() + '-' + Math.random().toString(36).slice(2)); }
  }
  async function deviceStillAllowed() {
    if (registering) return true;
    const { data, error } = await sb.rpc('check_device', { p_device: deviceId() });
    if (error) return true;                       // never lock anyone out because of a network or setup problem
    return data !== false;
  }
  async function kickedOut() {
    try { sessionStorage.setItem('ss_kicked', '1'); } catch { /* ignore */ }
    try { await Promise.race([sb.auth.signOut({ scope: 'local' }), new Promise((r) => setTimeout(r, 4000))]); } catch { /* ignore */ }
    try { Object.keys(localStorage).filter((k) => /^sb-.*-auth-token/.test(k)).forEach((k) => localStorage.removeItem(k)); } catch { /* ignore */ }
    location.href = location.pathname;
  }
  function startDeviceGuard() {
    if (guardTimer) return;
    const run = async () => { if (!(await deviceStillAllowed())) kickedOut(); };
    guardTimer = setInterval(run, 20000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) run(); });
  }

  async function onSession(session) {
    if (!session) {
      let kicked = false;
      try { kicked = sessionStorage.getItem('ss_kicked') === '1'; sessionStorage.removeItem('ss_kicked'); } catch { /* ignore */ }
      if (kicked) { showAuth('login'); authMsg('You were logged out because this account was opened on another device. Log in again to use it here.', 'err'); return; }
      if ($('#authView').classList.contains('hidden')) showLanding(); // keep the form open if someone is typing
      return;
    }
    show('#landingView', false); show('#navLogin', false); show('#navSignup', false); show('#landNav', false);
    userEmail = session.user.email;
    profile = await loadProfile(session.user.id);
    if (!registering && !(await deviceStillAllowed())) { kickedOut(); return; }
    startDeviceGuard();
    const a = accessOf(profile);

    $('#accEmail').textContent = userEmail;
    $('#accPlan').textContent = a.label;
    $('#accPlan').className = `plan ${a.kind}`;
    show('#accountBox', true);
    show('#authView', false);
    show('#adminBtn', a.kind === 'owner');
    show('#upgradeBtn', a.kind === 'trial' || a.kind === 'expired');

    if (a.ok) {
      show('#paywallView', false);
      show('#appView', true);
      show('#trialBanner', a.kind === 'trial');
      if (a.kind === 'trial') $('#trialText').textContent = `Free trial: ${a.label.split('· ')[1]}. You can view and export 15 new leads per day. Upgrade for every lead, every day.`;
      window.SS.plan = a.kind;
      if (!started) { started = true; window.startApp('supabase'); }
    } else {
      show('#appView', false);
      openPaywall(true);
      if (a.kind === 'none') {
        $('#payTitle').textContent = 'Account setup not finished';
        $('#payLead').textContent = 'Your account was created, but the database setup (supabase/setup.sql) has not been run yet. Please contact the owner.';
      }
    }
  }

  /* ---------- Upgrade / paywall ---------- */
  function openPaywall(blocking) {
    const a = accessOf(profile);
    $('#paywallView').classList.toggle('blocking', blocking);
    show('#payClose', !blocking);
    $('#payTitle').textContent = a.kind === 'expired' ? 'Your free trial has ended' : 'Upgrade to full access';
    $('#payLead').textContent = a.kind === 'expired'
      ? 'Upgrade to keep finding newly launched stores every day.'
      : 'Keep full access after your free trial ends.';
    $('#payPrice').innerHTML = `${esc(C.price || '$19')}<span>/ ${esc(C.pricePeriod || 'month')}</span>`;
    $('#payInstructions').textContent = C.paymentInstructions || '';
    $('#payBank').textContent = C.bankDetails || '';
    show('#payBank', Boolean(C.bankDetails));
    const card = Boolean(C.paystackPublicKey);
    // Payments are card only (Paystack). Telegram is just for support questions.
    show('#payCard', card);
    show('#paySupport', Boolean(SUPPORT_URL));
    show('#payInstructions', !card);
    show('#payBank', !card && Boolean(C.bankDetails));
    $('#payCard').textContent = `💳 Pay ${C.price || '$25'} (card or bank transfer)`;
    $('#payRefresh').textContent = card ? 'Already paid? Check my account' : "I've paid, check my account";
    payMsg('');
    show('#paywallView', true);
  }

  /* ---------- Card payment (Paystack, card only) ---------- */
  // Nigerian visitors pay in Naira (rate 1,500 per $). Everyone else pays $25 in USD once USD is enabled on Paystack (config.usdEnabled).
  function isNigeria() {
    let tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* ignore */ }
    const lang = (navigator.language || '').toLowerCase();
    return tz === 'Africa/Lagos' || lang === 'en-ng' || lang.endsWith('-ng');
  }
  function payPlan() {
    if (C.usdEnabled && !isNigeria()) return { currency: 'USD', amount: Number(C.paystackAmountUsd || 2500), label: C.price || '$25' };
    return { currency: C.paystackCurrency || 'NGN', amount: Number(C.paystackAmount), label: '₦' + (Number(C.paystackAmount) / 100).toLocaleString('en-US') };
  }
  const PENDING_KEY = 'storescout_pending_payment';
  function payMsg(text, kind = '') { const el = $('#payMsg'); el.textContent = text; el.className = `auth-msg ${kind}`; }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) return resolve();
      const s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Could not load the payment window. Check your internet and try again.'));
      document.head.appendChild(s);
    });
  }

  async function verifyPayment(reference) {
    payMsg('Confirming your payment…');
    const { data } = await sb.auth.getSession();
    if (!data.session) { payMsg('Please log in again.', 'err'); return false; }
    let j;
    try {
      const r = await fetch('api/paystack-verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
        body: JSON.stringify({ reference }),
      });
      j = await r.json();
    } catch { j = { ok: false, error: 'Could not reach the server. Click "Check my account" in a minute.' }; }
    if (j.ok) {
      try { localStorage.removeItem(PENDING_KEY); } catch { /* ignore */ }
      payMsg(`Payment confirmed! Full access until ${fmt(j.paid_until)}.`, 'ok');
      await onSession(data.session);
      setTimeout(() => show('#paywallView', false), 1500);
      return true;
    }
    if (/already used/i.test(j.error || '')) { try { localStorage.removeItem(PENDING_KEY); } catch { /* ignore */ } }
    payMsg(j.error || 'Payment could not be confirmed.', 'err');
    return false;
  }

  $('#payCard').addEventListener('click', async () => {
    try {
      await loadScript('https://js.paystack.co/v1/inline.js');
      const reference = `SS-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      try { localStorage.setItem(PENDING_KEY, reference); } catch { /* ignore */ }
      const handler = window.PaystackPop.setup({
        key: C.paystackPublicKey,
        email: userEmail,
        amount: payPlan().amount,
        currency: payPlan().currency,
        channels: payPlan().currency === 'NGN' ? ['card', 'bank_transfer'] : ['card'],   // bank transfer is for Naira only
        ref: reference,
        metadata: { user_id: profile && profile.id },
        callback: function (resp) { verifyPayment(resp.reference || reference); },
        onClose: function () { payMsg('Payment window closed.'); },
      });
      handler.openIframe();
    } catch (e) {
      payMsg(e.message || String(e), 'err');
    }
  });

  /* ---------- Admin panel (owner only) ---------- */
  let adminRows = [];
  async function openAdmin() {
    show('#adminView', true);
    $('#adminBody').innerHTML = '<tr><td colspan="6" class="sub">Loading…</td></tr>';
    const { data, error } = await sb.from('profiles').select('*').order('created_at', { ascending: false });
    if (error) { $('#adminBody').innerHTML = `<tr><td colspan="6">Error: ${esc(error.message)}</td></tr>`; return; }
    adminRows = data || [];
    renderAdmin();
  }

  function renderAdmin() {
    const q = $('#adminSearch').value.trim().toLowerCase();
    const rows = adminRows.filter((p) => !q || (p.email || '').toLowerCase().includes(q) || (p.note || '').toLowerCase().includes(q));
    const counts = { trial: 0, pro: 0, expired: 0 };
    adminRows.forEach((p) => { const k = accessOf(p).kind; if (k in counts) counts[k]++; });
    $('#adminStats').textContent = `${adminRows.length} accounts · ${counts.pro} paying · ${counts.trial} on trial · ${counts.expired} trial ended`;
    $('#adminBody').innerHTML = rows.map((p) => {
      const a = accessOf(p);
      const actions = p.is_owner ? '<span class="sub">owner</span>' : `
        <div class="adm-row">
          <button class="btn small" data-act="30" data-id="${p.id}">Paid +30 days</button>
          <button class="btn small" data-act="365" data-id="${p.id}">Paid +1 year</button>
        </div>
        <div class="adm-row">
          <button class="btn small" data-trial="3" data-id="${p.id}">Trial +3 days</button>
          <button class="btn small" data-trial="7" data-id="${p.id}">Trial +7 days</button>
        </div>
        <div class="adm-row">
          <input class="adm-days" type="number" min="1" max="3650" inputmode="numeric" placeholder="days" aria-label="Days" data-id="${p.id}">
          <button class="btn small" data-custom="trial" data-id="${p.id}">Add trial</button>
          <button class="btn small" data-custom="paid" data-id="${p.id}">Add paid</button>
        </div>
        <div class="adm-row"><button class="btn small danger" data-act="0" data-id="${p.id}">Remove access</button></div>`;
      return `<tr>
        <td><strong>${esc(p.email)}</strong><div class="sub">joined ${fmt(p.created_at)}</div></td>
        <td><span class="plan ${a.kind}">${esc(a.label)}</span></td>
        <td>${fmt(p.trial_ends)}</td>
        <td>${fmt(p.paid_until)}</td>
        <td><input class="note" data-id="${p.id}" value="${esc(p.note || '')}" placeholder="e.g. paid ₦15k 10 Dec"></td>
        <td class="admin-actions">${actions}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="6" class="sub">No accounts found.</td></tr>';
  }

  $('#adminBody').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || !b.dataset.id) return;
    const row = adminRows.find((p) => p.id === b.dataset.id);
    const who = row ? row.email : 'this account';
    let call;
    if (b.dataset.act !== undefined) {
      const days = Number(b.dataset.act);
      if (days === 0 && !confirm(`Remove access for ${who}?`)) return;
      call = () => sb.rpc('admin_set_access', { target: b.dataset.id, add_days: days });
    } else if (b.dataset.trial) {
      const days = Number(b.dataset.trial);
      call = () => sb.rpc('admin_extend_trial', { target: b.dataset.id, add_days: days });
    } else if (b.dataset.custom) {
      const box = b.parentElement.querySelector('.adm-days');
      const days = Math.floor(Number(box.value));
      if (!(days >= 1 && days <= 3650)) { alert('Type a number of days between 1 and 3650.'); box.focus(); return; }
      const kind = b.dataset.custom;
      if (!confirm(`Add ${days} day${days === 1 ? '' : 's'} of ${kind === 'trial' ? 'free trial' : 'paid access'} for ${who}?`)) return;
      call = () => sb.rpc(kind === 'trial' ? 'admin_extend_trial' : 'admin_set_access', { target: b.dataset.id, add_days: days });
    } else return;
    b.disabled = true;
    const { error } = await call();
    if (error) alert(/admin_extend_trial/.test(error.message) ? 'Run supabase/admin-extend.sql in Supabase first.' : error.message);
    await openAdmin();
  });

  $('#adminBody').addEventListener('change', async (e) => {
    if (!e.target.classList.contains('note')) return;
    const { error } = await sb.rpc('admin_set_note', { target: e.target.dataset.id, new_note: e.target.value });
    if (error) alert(error.message);
  });

  $('#adminSearch').addEventListener('input', renderAdmin);
  $('#adminClose').addEventListener('click', () => show('#adminView', false));
  $('#adminBtn').addEventListener('click', openAdmin);

  /* ---------- Auth form ---------- */
  document.addEventListener('click', (e) => {
    const go = e.target.closest && e.target.closest('[data-auth]');
    if (go) { e.preventDefault(); showAuth(go.dataset.auth); window.scrollTo(0, 0); return; }
    if (e.target.closest && e.target.closest('[data-home]')) { e.preventDefault(); showLanding(); window.scrollTo(0, 0); }
  });
  $('#tabLogin').addEventListener('click', () => setAuthMode('login'));
  $('#tabSignup').addEventListener('click', () => setAuthMode('signup'));
  $('#forgotLink').addEventListener('click', (e) => { e.preventDefault(); setAuthMode('reset'); });
  $('#backToLogin').addEventListener('click', (e) => { e.preventDefault(); setAuthMode('login'); });

  $('#authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const mode = $('#authForm').dataset.mode;
    const email = $('#authEmail').value.trim();
    const password = $('#authPass').value;
    const redirectTo = location.origin + location.pathname;
    $('#authSubmit').disabled = true;
    authMsg('Please wait…');
    try {
      if (mode === 'login') {
        registering = true;
        try {
          const { error } = await sb.auth.signInWithPassword({ email, password });
          if (error) throw error;
          await sb.rpc('register_device', { p_device: deviceId() });   // this device becomes the only active one
        } finally { registering = false; }
        const { data: cur } = await sb.auth.getSession();
        if (cur.session) onSession(cur.session);
      } else if (mode === 'signup') {
        if (password.length < 6) throw new Error('Password must be at least 6 characters.');
        const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo } });
        if (error) throw error;
        if (!data.session) authMsg('Almost done! Check your email and click the confirmation link, then log in here.', 'ok');
      } else if (mode === 'reset') {
        const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo });
        if (error) throw error;
        authMsg('If that email has an account, a reset link is on its way.', 'ok');
      } else if (mode === 'newpass') {
        if (password.length < 6) throw new Error('Password must be at least 6 characters.');
        const { error } = await sb.auth.updateUser({ password });
        if (error) throw error;
        authMsg('Password saved.', 'ok');
        const { data } = await sb.auth.getSession();
        await onSession(data.session);
      }
    } catch (err) {
      authMsg(err.message || String(err), 'err');
    } finally {
      $('#authSubmit').disabled = false;
    }
  });

  /* ---------- Top bar buttons ---------- */
  async function logOut() {
    try { await Promise.race([sb.auth.signOut({ scope: 'local' }), new Promise((r) => setTimeout(r, 4000))]); } catch { /* ignore */ }
    try { Object.keys(localStorage).filter((k) => /^sb-.*-auth-token/.test(k)).forEach((k) => localStorage.removeItem(k)); } catch { /* ignore */ }
    location.href = location.pathname;                 // fresh load -> home page
  }
  $('#logoutBtn').addEventListener('click', logOut);

  /* ---------- Account settings ---------- */
  function openSettings() {
    const a = accessOf(profile);
    $('#setEmail').textContent = userEmail || '';
    $('#setPlan').textContent = a.kind === 'owner' ? 'Owner' : a.kind === 'pro' ? 'Full access' : a.kind === 'trial' ? 'Free trial' : 'Trial ended';
    const until = a.kind === 'pro' ? profile.paid_until : a.kind === 'trial' || a.kind === 'expired' ? profile.trial_ends : null;
    show('#setUntil', Boolean(until)); show('#setUntilLabel', Boolean(until));
    if (until) { $('#setUntilLabel').textContent = a.kind === 'expired' ? 'Trial ended' : 'Access until'; $('#setUntil').textContent = fmt(until); }
    show('#setUpgrade', a.kind === 'trial' || a.kind === 'expired');
    $('#setPassForm').reset(); $('#setPassMsg').textContent = ''; $('#setPassMsg').className = 'auth-msg';
    show('#settingsView', true);
  }
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#setClose').addEventListener('click', () => show('#settingsView', false));
  $('#setLogout').addEventListener('click', logOut);
  $('#setUpgrade').addEventListener('click', () => { show('#settingsView', false); $('#upgradeBtn').click(); });
  $('#setPassForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = (t, k = '') => { const el = $('#setPassMsg'); el.textContent = t; el.className = 'auth-msg ' + k; };
    const oldP = $('#setPassOld').value, n1 = $('#setPassNew').value, n2 = $('#setPassNew2').value;
    if (n1.length < 6) return msg('The new password must be at least 6 characters.', 'err');
    if (n1 !== n2) return msg('The new passwords do not match.', 'err');
    if (n1 === oldP) return msg('Choose a password different from the current one.', 'err');
    $('#setPassBtn').disabled = true; msg('Saving…');
    registering = true;
    try {
      const chk = await sb.auth.signInWithPassword({ email: userEmail, password: oldP });
      if (chk.error) throw new Error('The current password is not correct.');
      const { error } = await sb.auth.updateUser({ password: n1 });
      if (error) throw error;
      $('#setPassForm').reset(); msg('Password changed. Use the new password next time you log in.', 'ok');
    } catch (err) { msg(err.message || String(err), 'err'); }
    finally { registering = false; $('#setPassBtn').disabled = false; }
  });
  $('#upgradeBtn').addEventListener('click', () => openPaywall(false));
  $('#trialUpgrade').addEventListener('click', () => openPaywall(false));
  $('#payClose').addEventListener('click', () => show('#paywallView', false));
  $('#payRefresh').addEventListener('click', async () => {
    let pending = null;
    try { pending = localStorage.getItem(PENDING_KEY); } catch { /* ignore */ }
    if (C.paystackPublicKey && pending && await verifyPayment(pending)) return;
    const { data } = await sb.auth.getSession();
    await onSession(data.session);
    if (!accessOf(profile).ok || accessOf(profile).kind === 'trial') alert('Your account is not activated yet. It will update as soon as your payment is confirmed.');
  });

  /* ---------- Start ---------- */
  let recovering = false;
  sb.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') { recovering = true; showAuth('newpass'); return; }
    if (recovering) return;
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') setTimeout(() => onSession(session), 0);
  });
  sb.auth.getSession().then(({ data }) => { if (!recovering) onSession(data.session); });
})();
