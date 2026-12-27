'use strict';
/* StoreScout: writes a short first message for a lead, personalised from what we know about the store.
   Nothing is sent anywhere: the person reads it, edits it and copies it. */
(function () {
  const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return Math.abs(h); };
  const pick = (arr, seed) => arr[seed % arr.length];

  function cleanName(l) {
    let n = String(l.name || l.domain || 'your store').split(/\s[|–—-]\s|\s:\s/)[0].trim();
    if (!n || n.length > 40) n = String(l.domain || 'your store').replace(/^www\./, '');
    return n;
  }
  function kind(l) {
    const c = String(l.category || '').trim();
    if (!c || /^general$/i.test(c)) return 'online store';
    return c.toLowerCase().replace(/\s*&\s*/g, ' and ') + ' store';
  }
  const PRIORITY = ['No reviews app', 'No pixel/analytics', 'No email capture', 'Free theme', 'Few products'];

  // What we noticed (worded carefully: our checks look at the public page only)
  function observation(g, l, seed) {
    const theme = l.theme && l.theme !== '–' ? l.theme : 'default';
    const n = l.products;
    const t = {
      'No reviews app': ['I could not see any customer reviews on the store yet', 'there do not seem to be product reviews on the store yet'],
      'No pixel/analytics': ['I could not spot any ad or visitor tracking on the site', 'it looks like visitor and ad tracking is not set up yet'],
      'No email capture': ['I did not see a way for visitors to join an email list', 'there does not seem to be an email sign-up on the store yet'],
      'Free theme': [`the store looks like it is using the free ${theme} theme`, `it seems to be running the standard ${theme} theme`],
      'Few products': [`the store has ${n} product${n === 1 ? '' : 's'} so far`, `I saw ${n} product${n === 1 ? '' : 's'} listed so far`],
    }[g];
    return t ? pick(t, seed) : '';
  }
  // Why it matters, in one plain line
  const WHY = {
    'No reviews app': 'Shoppers trust a new store much more when they can see what other buyers say.',
    'No pixel/analytics': 'Without it, it is hard to know which visitors come from ads or to bring them back later.',
    'No email capture': 'An email list is one of the cheapest ways to bring first-time visitors back to buy.',
    'Free theme': 'A few small design changes can make a new store look more trusted and more memorable.',
    'Few products': 'A fuller catalogue and clearer product pages usually help visitors find something to buy.',
  };

  function build(l, opts) {
    const o = Object.assign({ channel: 'email', name: '', offer: '', variant: 0 }, opts || {});
    const seed = hash(String(l.domain || l.name || 'x')) + o.variant;
    const store = cleanName(l);
    const what = kind(l);
    const a = (w) => (/^[aeiou]/i.test(w) ? 'an ' : 'a ') + w;
    const me = (o.name || '').trim() || '[Your name]';
    const offer = (o.offer || '').trim() || 'I help new online stores look more trustworthy and turn more visitors into customers.';
    const gaps = (l.gaps || []).slice().sort((a, b) => PRIORITY.indexOf(a) - PRIORITY.indexOf(b)).filter((g) => PRIORITY.includes(g));
    const g1 = gaps[0], g2 = gaps[1];

    let recent = false;
    try { const DD = window.StoreDetect || window.D || window.Detect; const t = DD && DD.launchInfo ? DD.launchInfo(l).ts : null; recent = t && Date.now() - t < 21 * 86400000; } catch { /* ignore */ }

    const hello = pick([`Hi ${store} team,`, 'Hi there,', `Hello ${store} team,`], seed);
    const congrats = recent
      ? pick([`Congratulations on the recent launch of ${store}.`, `I saw that ${store} only just launched, congratulations.`], seed + 1)
      : pick([`I came across ${store} and liked the ${what}.`, `I had a look at ${store}, ${a(what)}.`], seed + 1);

    let notice;
    if (g1) {
      const o1 = observation(g1, l, seed + 2);
      const o2 = g2 ? observation(g2, l, seed + 3) : '';
      notice = `While looking around, ${o1}${o2 ? `, and ${o2}` : ''}. ${WHY[g1]}`;
    } else {
      notice = `New stores often get their first sales from small tweaks to how the store looks and how products are shown.`;
    }

    const ask = pick([
      'Would it help if I sent two or three quick ideas for the store?',
      'Happy to share a few quick ideas if that would be useful. Should I send them over?',
      'If you like, I can send a few specific suggestions. Would that be useful?',
    ], seed + 4);
    const sign = pick([`Best,\n${me}`, `Kind regards,\n${me}`, `Thanks,\n${me}`], seed + 5);

    const subjects = [`Quick idea for ${store}`, `A small tip for ${store}`, `Something I noticed on ${store}`];
    if (o.channel === 'whatsapp') {
      const wa = g1 ? `${congrats} ${cap(observation(g1, l, seed + 2))}. ${WHY[g1]}` : congrats;
      return { subject: '', body: `${hello}\n\n${wa}\n\n${offer} ${ask}\n\n${me}` };
    }
    if (o.channel === 'dm') {
      const short = g1 ? `${congrats} ${cap(observation(g1, l, seed + 2))}. ${ask}` : `${congrats} ${ask}`;
      return { subject: '', body: `${hello}\n\n${short}\n\n${me}` };
    }
    return { subject: pick(subjects, seed + 6), body: `${hello}\n\n${congrats}\n\n${notice}\n\n${offer} ${ask}\n\n${sign}` };
  }
  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

  window.SSMessage = { build };
})();
