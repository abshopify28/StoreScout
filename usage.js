/* Usage tracking (what members do in the app) + the Admin > Activity tab.
   Needs supabase/usage-tracking.sql. If that is not run yet, tracking quietly does nothing. */
(function () {
  const FEATURES = [
    ['#dayStrip .day', 'open_date'], ['#chipBox .chip', 'filter_chip'], ['#exportBtn', 'export_csv'],
    ['#checkListBtn', 'check_store'], ['#discoverBtn', 'discover'], ['#spyBtn', 'spy_open'], ['#spyPage button', 'spy_use'],
    ['.msg-btn', 'message_helper'], ['[data-upgrade]', 'upgrade_click'], ['#settingsBtn', 'settings'],
    ['.wa-btn', 'whatsapp_click'], ['[data-status]', 'lead_status'],
  ];
  const LABEL = {
    open_date: 'Opened a launch date', filter_chip: 'Used a platform/category filter', export_csv: 'Exported CSV', check_store: 'Checked stores',
    discover: 'Discovered domains', spy_open: 'Opened Spy on Stores', spy_use: 'Used Spy on Stores', message_helper: 'Used the message helper',
    upgrade_click: 'Clicked Upgrade', settings: 'Opened Settings', whatsapp_click: 'Clicked WhatsApp on a lead', lead_status: 'Changed a lead status', search: 'Searched leads',
  };
  const label = (k) => LABEL[k] || k;
  const sb = () => window.SS && window.SS.sb;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------- tracker ---------- */
  let queue = [], activeSecs = 0, lastTouch = 0, on = false, dead = false, timers = [];
  const touch = () => { lastTouch = Date.now(); };
  const push = (ev, meta) => { if (on) queue.push(meta ? { ev, meta } : { ev }); if (queue.length >= 20) flush(); };

  async function flush() {
    if (!on || dead || !sb()) return;
    if (activeSecs >= 5) { queue.push({ ev: 'active', meta: { s: activeSecs } }); activeSecs = 0; }
    if (!queue.length) return;
    const batch = queue.splice(0, 50);
    try {
      const { error } = await sb().rpc('log_usage', { p_events: batch });
      if (error) { if (/log_usage|does not exist|schema cache/i.test(error.message)) dead = true; }   // SQL not run yet: stop trying
    } catch { /* offline: drop it */ }
  }

  function begin() {
    if (on) return;
    on = true;
    let gap = true;
    try { const t = Number(localStorage.getItem('ss_last_act') || 0); gap = Date.now() - t > 30 * 60 * 1000; } catch { /* ignore */ }
    if (gap) push('session', { plan: window.SS.plan || '', w: innerWidth < 700 ? 'phone' : 'desktop' });
    touch();
    timers.push(setInterval(() => {
      if (document.hidden) return;
      if (Date.now() - lastTouch < 60000) activeSecs += 15;          // only counts while they are really using it
      try { localStorage.setItem('ss_last_act', String(Date.now())); } catch { /* ignore */ }
    }, 15000));
    timers.push(setInterval(flush, 30000));
  }
  function end() { flush(); on = false; queue = []; activeSecs = 0; timers.forEach(clearInterval); timers = []; }

  ['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach((e) => addEventListener(e, touch, { passive: true, capture: true }));
  document.addEventListener('click', (e) => {
    if (!on) return;
    for (const [sel, ev] of FEATURES) if (e.target.closest(sel)) { push(ev); break; }
  }, true);
  let st; const searchEl = $('#search');
  if (searchEl) searchEl.addEventListener('input', () => { clearTimeout(st); st = setTimeout(() => { if (searchEl.value.trim()) push('search'); }, 1500); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  addEventListener('pagehide', flush);

  // start once a member is signed in and the app is open
  setInterval(() => { const ready = window.SS && window.SS.plan && !$('#appView').classList.contains('hidden'); if (ready && !on) begin(); if (!ready && on) end(); }, 1500);

  /* ---------- Admin > Activity tab ---------- */
  const pane = $('#usagePane');
  if (!pane) return;
  let days = 30, loaded = false;

  document.querySelectorAll('.adm-tabs button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.adm-tabs button').forEach((x) => x.classList.toggle('on', x === b));
    const act = b.dataset.tab === 'activity';
    $('#adminAccounts').classList.toggle('hidden', act);
    pane.classList.toggle('hidden', !act);
    if (act) loadUsage();
  }));
  $('#adminBtn').addEventListener('click', () => {            // opening Admin always starts on Accounts
    const first = document.querySelector('.adm-tabs button[data-tab="accounts"]'); if (first) first.click();
  });

  async function loadUsage() {
    pane.querySelector('.us-body').innerHTML = '<p class="hint">Loading…</p>';
    const { data, error } = await sb().rpc('admin_usage', { p_days: days, p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' });
    if (error) {
      pane.querySelector('.us-body').innerHTML = /admin_usage|does not exist|schema cache/i.test(error.message)
        ? '<p class="hint">Run <b>supabase/usage-tracking.sql</b> in Supabase once, then open this tab again.</p>'
        : `<p class="hint">Error: ${esc(error.message)}</p>`;
      return;
    }
    loaded = true; drawUsage(data);
  }

  const ago = (t) => {
    if (!t) return 'never';
    const m = Math.round((Date.now() - new Date(t).getTime()) / 60000);
    if (m < 2) return 'just now'; if (m < 60) return m + ' min ago'; if (m < 1440) return Math.round(m / 60) + ' h ago';
    const d = Math.round(m / 1440); return d + (d === 1 ? ' day ago' : ' days ago');
  };
  const mins = (n) => (n >= 60 ? (n / 60).toFixed(1) + ' h' : Math.round(n) + ' min');

  function drawUsage(d) {
    const t = d.totals, max = Math.max(1, ...d.daily.map((x) => x.users));
    const tile = (n, l) => `<div class="us-tile"><b>${n}</b><span>${l}</span></div>`;
    const bars = d.daily.map((x) => `<div class="us-bar" title="${x.day}: ${x.users} active, ${x.minutes} min, ${x.actions} actions"><i style="height:${Math.max(3, (x.users / max) * 100)}%"></i><em>${new Date(x.day + 'T00:00:00').getDate()}</em></div>`).join('');
    const fmax = Math.max(1, ...d.features.map((f) => f.n));
    const feats = d.features.length ? d.features.map((f) => `<div class="us-feat"><span>${esc(label(f.ev))}</span><div class="us-track"><i style="width:${(f.n / fmax) * 100}%"></i></div><b>${f.n}</b><small>${f.users} user${f.users === 1 ? '' : 's'}</small></div>`).join('') : '<p class="hint">No activity recorded yet. It starts filling in as members use the app.</p>';
    const users = d.users.map((u) => `<tr>
      <td><b>${esc(u.email)}</b><div class="sub">${u.plan === 'paid' ? 'Paid' : u.plan === 'trial' ? 'On trial' : 'Trial ended'}</div></td>
      <td>${ago(u.last_seen)}</td><td>${u.sessions}</td><td>${mins(u.minutes)}</td><td>${u.actions}</td>
      <td>${(u.top || []).map((x) => `<span class="chip">${esc(label(x.ev))} · ${x.n}</span>`).join(' ') || '<span class="sub">–</span>'}</td></tr>`).join('');
    pane.querySelector('.us-body').innerHTML = `
      <div class="us-tiles">
        ${tile(t.active_today, 'active today')}${tile(t.active_7d, 'active in 7 days')}${tile(t.active_period, `active in ${days} days`)}
        ${tile(t.sessions, 'visits')}${tile(mins(t.minutes), 'time in app')}${tile(t.actions, 'actions')}
        ${tile(t.never_used, 'signed up, never opened the app')}
      </div>
      <h3>Active people per day</h3><div class="us-bars">${bars}</div>
      <h3>What people use</h3><div class="us-feats">${feats}</div>
      <h3>Each member</h3>
      <div class="table-wrap"><table class="us-table"><thead><tr><th>Member</th><th>Last seen</th><th>Visits</th><th>Time</th><th>Actions</th><th>Most used</th></tr></thead><tbody>${users || '<tr><td colspan="6" class="sub">No members yet.</td></tr>'}</tbody></table></div>`;
  }
  pane.querySelector('.us-range').addEventListener('change', (e) => { days = Number(e.target.value); loadUsage(); });
})();
