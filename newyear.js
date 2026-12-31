/* New Year sparkle: falling gold confetti + greeting.
   Owner sees it now (preview). Everyone sees it 1-10 January 2027. */
(function () {
  const START = new Date('2027-01-01T00:00:00+01:00').getTime();
  const END = new Date('2027-01-11T00:00:00+01:00').getTime();
  let closed = false, canvas = null, raf = 0, bar = null, flakes = [];

  const allowed = () => {
    const now = Date.now();
    if (now >= END) return false;
    const plan = window.SS && window.SS.plan;
    if (plan === 'owner') return true;
    return plan && now >= START;
  };

  function stop() {
    cancelAnimationFrame(raf); raf = 0;
    if (canvas) { canvas.remove(); canvas = null; }
    if (bar) { bar.remove(); bar = null; }
  }

  function start() {
    if (canvas || closed) return;
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:9998';
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    const size = () => { if (!canvas) return; canvas.width = innerWidth; canvas.height = innerHeight; };
    size(); addEventListener('resize', size);
    const colors = ['#ffd700', '#ffe98a', '#ffffff', '#ff7ab6', '#7ad7ff', '#b69cff'];
    const count = innerWidth < 700 ? 22 : 50;
    const make = (top) => ({
      x: Math.random() * canvas.width, y: top ? Math.random() * canvas.height : -10,
      r: 2 + Math.random() * 4, v: 0.6 + Math.random() * 1.4, s: Math.random() * Math.PI * 2,
      c: colors[(Math.random() * colors.length) | 0], star: Math.random() < 0.3,
    });
    flakes = Array.from({ length: count }, () => make(true));
    const star = (x, y, r) => {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4, rr = i % 2 ? r * 0.4 : r * 1.6; ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
      ctx.closePath(); ctx.fill();
    };
    let last = 0;
    const tick = (t) => {
      raf = requestAnimationFrame(tick);
      if (document.hidden || t - last < 34) return;      // about 30 frames a second, and nothing in a hidden tab
      last = t;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      flakes.forEach((f, i) => {
        f.y += f.v; f.x += Math.sin(t / 900 + f.s) * 0.6;
        if (f.y > canvas.height + 10) flakes[i] = make(false);
        ctx.globalAlpha = 0.55 + 0.45 * Math.abs(Math.sin(t / 400 + f.s));
        ctx.fillStyle = f.c;
        if (f.star) star(f.x, f.y, f.r * 0.8); else { ctx.beginPath(); ctx.arc(f.x, f.y, f.r * 0.7, 0, 7); ctx.fill(); }
      });
    };
    raf = requestAnimationFrame(tick);

    bar = document.createElement('div');
    bar.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:9999;background:#1d1a10;color:#ffe98a;border:1px solid #ffd700;border-radius:999px;padding:8px 14px 8px 18px;font:600 14px Instrument Sans,system-ui,sans-serif;display:flex;gap:10px;align-items:center;box-shadow:0 6px 24px rgba(0,0,0,.25);max-width:92vw';
    const preview = (window.SS && window.SS.plan === 'owner') && Date.now() < START;
    bar.innerHTML = '<span>✨ Happy New Year 2027 from StoreScout!' + (preview ? ' <em style="opacity:.7;font-weight:400">(preview: only you see this)</em>' : '') + '</span><button type="button" aria-label="Close" style="background:none;border:0;color:#ffe98a;font-size:18px;cursor:pointer;line-height:1">×</button>';
    bar.querySelector('button').onclick = () => { closed = true; stop(); };
    document.body.appendChild(bar);
  }

  setInterval(() => { if (allowed()) start(); else { closed = false; stop(); } }, 1500);
})();
