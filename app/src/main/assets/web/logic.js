// Výpočty indikátorů, zón a signálů. Bez závislostí, běží v prohlížeči i v Node (pro testy).
// Svíčka: {t: unix sekundy, o, h, l, c, v}. Pole jsou seřazená od nejstarší.
(function (root) {
  'use strict';

  // ------------------------------------------------------------ indikátory
  function ema(x, n) {
    const out = new Array(x.length).fill(null);
    const k = 2 / (n + 1);
    let prev = null, sum = 0;
    for (let i = 0; i < x.length; i++) {
      if (i < n - 1) { sum += x[i]; continue; }
      if (i === n - 1) { sum += x[i]; prev = sum / n; }
      else prev = x[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }

  function rsi(c, n = 14) {
    const out = new Array(c.length).fill(null);
    let g = 0, l = 0;
    for (let i = 1; i < c.length; i++) {
      const d = c[i] - c[i - 1];
      const up = Math.max(d, 0), dn = Math.max(-d, 0);
      if (i <= n) { g += up; l += dn; if (i === n) { g /= n; l /= n; } else continue; }
      else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
      out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
    return out;
  }

  function atr(k, n = 14) {
    const out = new Array(k.length).fill(null);
    let a = null;
    for (let i = 1; i < k.length; i++) {
      const tr = Math.max(k[i].h - k[i].l, Math.abs(k[i].h - k[i - 1].c), Math.abs(k[i].l - k[i - 1].c));
      a = i <= n ? (a ?? 0) + tr / n : (a * (n - 1) + tr) / n;
      if (i >= n) out[i] = a;
    }
    return out;
  }

  // nejvyšší high / nejnižší low předchozích n svíček (bez aktuální), jako rolling(n).shift(1)
  function donchian(k, n) {
    const hi = new Array(k.length).fill(null), lo = new Array(k.length).fill(null);
    for (let i = n; i < k.length; i++) {
      let h = -Infinity, l = Infinity;
      for (let j = i - n; j < i; j++) { if (k[j].h > h) h = k[j].h; if (k[j].l < l) l = k[j].l; }
      hi[i] = h; lo[i] = l;
    }
    return { hi, lo };
  }

  // ------------------------------------------------------------ strategie 1: Donchian 55/20
  // Long: close > high 55 → vstup, close < low 20 → výstup (backtest BTC 1D).
  // Short (zrcadlo): close < low 55 → vstup, close > high 20 → výstup (NETESTOVÁNO).
  function donchianSignals(k, entry = 55, exit = 20) {
    const e = donchian(k, entry), x = donchian(k, exit);
    const events = [];
    let L = 0, S = 0;
    for (let i = 0; i < k.length; i++) {
      const c = k[i].c;
      if (L === 0 && e.hi[i] !== null && c > e.hi[i]) { L = 1; events.push({ i, side: 'long', kind: 'entry', price: c }); }
      else if (L === 1 && x.lo[i] !== null && c < x.lo[i]) { L = 0; events.push({ i, side: 'long', kind: 'exit', price: c }); }
      if (S === 0 && e.lo[i] !== null && c < e.lo[i]) { S = 1; events.push({ i, side: 'short', kind: 'entry', price: c }); }
      else if (S === 1 && x.hi[i] !== null && c > x.hi[i]) { S = 0; events.push({ i, side: 'short', kind: 'exit', price: c }); }
    }
    return { events, long: L, short: S, entryHi: e.hi, entryLo: e.lo, exitHi: x.hi, exitLo: x.lo };
  }

  // ------------------------------------------------------------ strategie 2: FVG pullback
  // Býčí FVG: low[i] > high[i-2] a mezera > 0,4 % (jako backtest, N=20). Limit buy na horní hraně
  // (low[i]) platí WAIT svíček, stop pod spodní hranou (high[i-2]), cíl RR násobek rizika,
  // časový limit MAX_HOLD svíček. Medvědí zrcadlo pro short je NETESTOVANÉ.
  const FVG_MIN = 0.004, WAIT = 10, MAX_HOLD = 30, RR = 2;

  function fvgList(k) {
    const out = [];
    for (let i = 2; i < k.length; i++) {
      const up = k[i].l - k[i - 2].h;
      if (up > 0 && up / k[i - 2].h > FVG_MIN) out.push({ i, side: 'long', top: k[i].l, bot: k[i - 2].h });
      const dn = k[i - 2].l - k[i].h;
      if (dn > 0 && dn / k[i - 2].l > FVG_MIN) out.push({ i, side: 'short', top: k[i - 2].l, bot: k[i].h });
    }
    return out;
  }

  // Simulace podle smc_backtest.py (jedna pozice, stop má přednost před cílem ve stejné svíčce).
  // Vrací obchody, rozpracovaný setup (čekající limit) a otevřený obchod na konci dat.
  function fvgTrades(k, side = 'long', opts = {}) {
    const rr = opts.rr ?? RR, wait = opts.wait ?? WAIT, hold = opts.hold ?? MAX_HOLD;
    const n = k.length, L = side === 'long';
    const sig = new Map();
    for (const f of fvgList(k)) if (f.side === side && !sig.has(f.i)) sig.set(f.i, f);
    const trades = [];
    let pending = null, open = null;
    let i = 0;
    while (i < n) {
      const f = sig.get(i);
      if (!f) { i++; continue; }
      const px = L ? f.top : f.bot, stop = L ? f.bot : f.top;
      let ei = null, epx = null;
      for (let j = i + 1; j < Math.min(i + 1 + wait, n); j++) {
        if (L ? k[j].l <= px : k[j].h >= px) { ei = j; epx = L ? Math.min(px, k[j].o) : Math.max(px, k[j].o); break; }
      }
      if (ei === null) {
        if (i + wait >= n) pending = { setupI: i, entry: px, stop, target: L ? px + rr * (px - stop) : px - rr * (stop - px), expiresI: i + wait, fvg: f };
        i++; continue;
      }
      const risk = L ? epx - stop : stop - epx;
      if (risk <= 0) { i++; continue; }
      const target = L ? epx + rr * risk : epx - rr * risk;
      let xi = null, xpx = null, why = null;
      if (L ? k[ei].l <= stop : k[ei].h >= stop) { xi = ei; xpx = stop; why = 'stop'; }
      for (let j = ei + 1; xi === null && j < Math.min(ei + 1 + hold, n); j++) {
        if (L ? k[j].l <= stop : k[j].h >= stop) { xi = j; xpx = L ? Math.min(stop, k[j].o) : Math.max(stop, k[j].o); why = 'stop'; }
        else if (L ? k[j].h >= target : k[j].l <= target) { xi = j; xpx = L ? Math.max(target, k[j].o) : Math.min(target, k[j].o); why = 'cíl'; }
      }
      const tr = { setupI: i, ei, epx, stop, target, fvg: f };
      if (xi === null) {
        if (ei + hold >= n) { open = { ...tr, expiresI: ei + hold }; trades.push(tr); break; }
        xi = ei + hold; xpx = k[xi].c; why = 'čas';
      }
      Object.assign(tr, { xi, xpx, why, ret: L ? xpx / epx - 1 : epx / xpx - 1 });
      trades.push(tr);
      pending = null;
      i = xi + 1;
    }
    return { trades, pending, open };
  }

  // ------------------------------------------------------------ zóny (jen vizuální, netestované)
  // Klasická RSI divergence mezi dvěma po sobě jdoucími swingy (pivot ±w).
  // Bull: cena nižší low, RSI vyšší low (a RSI v dolní polovině). Bear: cena vyšší high, RSI nižší high (RSI v horní polovině).
  // Pivot je potvrzený až w svíček po něm. Jen vizuální, netestováno.
  // Klasická RSI divergence mezi dvěma po sobě jdoucími swingy ceny (pivot ±w).
  // RSI se bere v jeho vlastním extrému u swingu (okno ±w svíček), ne jen na svíčce swingu ceny,
  // aby čára v RSI vedla mezi skutečnými vrcholy/dny RSI.
  // Bull: cena nižší low, RSI vyšší low (RSI v dolní polovině). Bear: cena vyšší high, RSI nižší high (RSI v horní polovině).
  // Pivot je potvrzený až w svíček po něm. Jen vizuální, netestováno.
  function divergences(k, r, w = 3, minGap = 5, maxGap = 60) {
    const { hs, ls } = pivots(k, w), out = [];
    const ext = (i, hi) => {
      let bi = null;
      for (let j = Math.max(0, i - w); j <= Math.min(r.length - 1, i + w); j++) {
        if (r[j] == null) continue;
        if (bi == null || (hi ? r[j] > r[bi] : r[j] < r[bi])) bi = j;
      }
      return bi;
    };
    for (const [list, hi] of [[ls, false], [hs, true]]) {
      for (let j = 1; j < list.length; j++) {
        const a = list[j - 1], b = list[j], gap = b.i - a.i;
        if (gap < minGap || gap > maxGap) continue;
        const ia = ext(a.i, hi), ib = ext(b.i, hi);
        if (ia == null || ib == null || ib <= ia) continue;
        const loc = i => [i - 1, i + 1].every(x => r[x] == null || (hi ? r[i] >= r[x] : r[i] <= r[x]));
        if (!loc(ia) || !loc(ib)) continue; // extrém RSI musí být jeho vlastní vrchol / dno
        const ra = r[ia], rb = r[ib];
        // RSI mezi oběma body nesmí čáru prorazit (jinak to nejsou dva navazující vrcholy/dny RSI)
        let clean = true;
        for (let x = ia + 1; x < ib && clean; x++) {
          const lv = ra + (rb - ra) * (x - ia) / (ib - ia);
          if (r[x] != null && (hi ? r[x] > lv + 0.5 : r[x] < lv - 0.5)) clean = false;
        }
        if (!clean) continue;
        if (!hi && b.p < a.p && rb > ra && Math.min(ra, rb) < 45) out.push({ type: 'bull', a: a.i, b: b.i, pa: a.p, pb: b.p, ia, ib, ra, rb });
        if (hi && b.p > a.p && rb < ra && Math.max(ra, rb) > 55) out.push({ type: 'bear', a: a.i, b: b.i, pa: a.p, pb: b.p, ia, ib, ra, rb });
      }
    }
    return out.sort((x, y) => x.b - y.b);
  }
  function pivots(k, w = 5) {
    const hs = [], ls = [];
    for (let i = w; i < k.length - w; i++) {
      let isH = true, isL = true;
      for (let j = i - w; j <= i + w; j++) {
        if (j === i) continue;
        if (k[j].h >= k[i].h) isH = false;
        if (k[j].l <= k[i].l) isL = false;
      }
      if (isH) hs.push({ i, p: k[i].h });
      if (isL) ls.push({ i, p: k[i].l });
    }
    return { hs, ls };
  }

  // Supporty a rezistence: shluky swing high/low v toleranci 0,6 ATR, seřazené podle počtu dotyků.
  function srLevels(k, max = 4) {
    if (k.length < 30) return [];
    const a = atr(k)[k.length - 1] || (k[k.length - 1].c * 0.01);
    const from = Math.max(0, k.length - 300);
    const { hs, ls } = pivots(k, 5);
    const pts = [...hs, ...ls].filter(p => p.i >= from).sort((x, y) => x.p - y.p);
    const cl = [];
    for (const p of pts) {
      const last = cl[cl.length - 1];
      if (last && p.p - last.min <= 0.8 * a) { last.pts.push(p); last.max = p.p; }
      else cl.push({ pts: [p], min: p.p, max: p.p });
    }
    const last = k[k.length - 1].c;
    const lv = cl.map(c => ({
      price: c.pts.reduce((s, p) => s + p.p, 0) / c.pts.length,
      touches: c.pts.length,
      first: Math.min(...c.pts.map(p => p.i)),
      lastI: Math.max(...c.pts.map(p => p.i)),
      lo: c.min, hi: c.max,
    })).filter(l => l.touches >= 2);
    const below = lv.filter(l => l.price < last).sort((x, y) => y.price - x.price).slice(0, max);
    const above = lv.filter(l => l.price >= last).sort((x, y) => x.price - y.price).slice(0, max);
    return [...below.map(l => ({ ...l, type: 'support' })), ...above.map(l => ({ ...l, type: 'resistance' }))];
  }

  // Nevyplněné FVG: býčí je "vyplněná", když pozdější low klesne pod spodní hranu (u medvědí naopak).
  function openFvgs(k, max = 5) {
    const out = [];
    for (const f of fvgList(k)) {
      let filled = false, touched = false;
      for (let j = f.i + 1; j < k.length; j++) {
        if (f.side === 'long') { if (k[j].l <= f.bot) { filled = true; break; } if (k[j].l <= f.top) touched = true; }
        else { if (k[j].h >= f.top) { filled = true; break; } if (k[j].h >= f.bot) touched = true; }
      }
      if (!filled) out.push({ ...f, start: f.i - 2, touched });
    }
    // jen mezery v dosahu ceny (±20 %), aby graf nebyl přeplněný
    const c = k[k.length - 1].c;
    return out.filter(f => f.bot < c * 1.2 && f.top > c * 0.8).slice(-max);
  }

  // Order blocky: průraz struktury (close nad posledním swing high) → poslední červená svíčka před ním.
  // Platný, dokud close neprorazí opačnou stranu bloku. Backtest na BTC 1D vyšel ztrátově, proto jen vizuálně.
  function orderBlocks(k, max = 4) {
    const { hs, ls } = pivots(k, 3);
    const out = [];
    const scan = (sw, bull) => {
      let used = new Set();
      for (const s of sw) {
        for (let i = s.i + 4; i < k.length; i++) {
          const broke = bull ? k[i].c > s.p : k[i].c < s.p;
          if (!broke) continue;
          for (let j = i - 1; j >= Math.max(s.i - 10, 0); j--) {
            const opp = bull ? k[j].c < k[j].o : k[j].c > k[j].o;
            if (opp) {
              if (!used.has(j)) {
                used.add(j);
                let valid = true;
                for (let m = i + 1; m < k.length; m++) if (bull ? k[m].c < k[j].l : k[m].c > k[j].h) { valid = false; break; }
                if (valid) out.push({ i: j, bosI: i, side: bull ? 'long' : 'short', top: k[j].h, bot: k[j].l });
              }
              break;
            }
          }
          break;
        }
      }
    };
    scan(hs, true); scan(ls, false);
    out.sort((a, b) => a.i - b.i);
    return out.slice(-max);
  }

  // Zlomy struktury: close prorazí poslední potvrzený swing high/low (pivot ±w svíček).
  // Ve směru dosavadního trendu = BOS, proti němu = CHoCH (změna charakteru). Jen vizuální.
  function structure(k, w = 5, max = 6) {
    const { hs, ls } = pivots(k, w);
    const ev = [];
    let trend = null, hi = null, lo = null, hiIdx = 0, loIdx = 0;
    for (let i = 0; i < k.length; i++) {
      while (hiIdx < hs.length && hs[hiIdx].i + w <= i) { hi = { ...hs[hiIdx] }; hiIdx++; }
      while (loIdx < ls.length && ls[loIdx].i + w <= i) { lo = { ...ls[loIdx] }; loIdx++; }
      if (hi && !hi.broken && k[i].c > hi.p) {
        ev.push({ i, from: hi.i, price: hi.p, dir: 'up', type: trend === 'down' ? 'CHoCH' : 'BOS' });
        hi.broken = true; trend = 'up';
      }
      if (lo && !lo.broken && k[i].c < lo.p) {
        ev.push({ i, from: lo.i, price: lo.p, dir: 'down', type: trend === 'up' ? 'CHoCH' : 'BOS' });
        lo.broken = true; trend = 'down';
      }
    }
    return { events: ev.slice(-max), trend };
  }

  // ------------------------------------------------------------ strategie 3: sweep 12h + structure break 1h
  // Sweep: uzavřená 12h svíčka má low pod posledním potvrzeným 12h swing low (pivot ±w12),
  // ale close zpět nad ním. Pak do `window` hodin: 1h close nad posledním potvrzeným 1h swing high
  // (pivot ±w1), který vznikl od začátku sweep svíčky = vstup LONG na close. Stop = low sweep svíčky,
  // cíl = rr násobek rizika, časový limit `hold` hodin. Když 1h close spadne pod low sweepu, setup padá.
  const SB = { w12: 3, w1: 3, window: 24, rr: 2, hold: 72 };
  function sweeps12(k12, w12 = SB.w12) {
    const { ls } = pivots(k12, w12);
    const out = [];
    let li = 0, lo = null;
    for (let i = 0; i < k12.length; i++) {
      while (li < ls.length && ls[li].i + w12 <= i) { lo = { ...ls[li] }; li++; }
      if (lo && !lo.used && k12[i].l < lo.p && k12[i].c > lo.p) {
        out.push({ i, t: k12[i].t, tClose: k12[i].t + 43200, low: k12[i].l, level: lo.p, pivotI: lo.i });
        lo.used = true;
      }
    }
    return out;
  }
  function sweepBos(k12, k1, o = {}) {
    const P = { ...SB, ...o };
    const sw = sweeps12(k12, P.w12);
    const { hs } = pivots(k1, P.w1);
    const idxAt = t => { let lo = 0, hi = k1.length; while (lo < hi) { const m = (lo + hi) >> 1; if (k1[m].t < t) lo = m + 1; else hi = m; } return lo; };
    const trades = [];
    let busyUntil = -1, active = null, open = null;
    for (const s of sw) {
      const j0 = idxAt(s.tClose), jStart = idxAt(s.t);
      if (j0 >= k1.length) { active = { sweep: s, ref: null }; continue; }
      if (j0 <= busyUntil) continue;
      let entry = null, ref = null, broken = false;
      for (let j = j0; j < Math.min(j0 + P.window, k1.length); j++) {
        if (k1[j].c < s.low) { broken = true; break; }
        ref = null;
        for (let h = hs.length - 1; h >= 0; h--) { const pv = hs[h]; if (pv.i + P.w1 > j) continue; if (pv.i < jStart) break; ref = pv; break; }
        if (ref && k1[j].c > ref.p) { entry = j; break; }
      }
      if (entry === null) {
        if (!broken && j0 + P.window > k1.length) active = { sweep: s, ref, expires: s.tClose + P.window * 3600 };
        continue;
      }
      const epx = k1[entry].c, stop = s.low, risk = epx - stop;
      if (risk <= 0) continue;
      const target = epx + P.rr * risk;
      const tr = { sweep: s, ei: entry, et: k1[entry].t, epx, stop, target, ref: ref.p };
      for (let j = entry + 1; j < Math.min(entry + 1 + P.hold, k1.length); j++) {
        if (k1[j].l <= stop) { tr.xi = j; tr.xpx = Math.min(stop, k1[j].o); tr.why = 'stop'; break; }
        if (k1[j].h >= target) { tr.xi = j; tr.xpx = Math.max(target, k1[j].o); tr.why = 'cíl'; break; }
      }
      if (tr.xi == null) {
        if (entry + P.hold >= k1.length) { open = tr; trades.push(tr); busyUntil = k1.length; continue; }
        tr.xi = entry + P.hold; tr.xpx = k1[tr.xi].c; tr.why = 'čas';
      }
      tr.ret = tr.xpx / tr.epx - 1; tr.xt = k1[tr.xi].t;
      trades.push(tr); busyUntil = tr.xi;
      active = null;
    }
    if (active && active.expires && active.expires < k1[k1.length - 1].t) active = null;
    return { sweeps: sw, trades, active, open };
  }

  // Jen nejbližší zóny k ceně: pod cenou býčí, nad cenou medvědí.
  function nearest(zones, price, perSide) {
    const mid = z => (z.top + z.bot) / 2;
    const below = zones.filter(z => mid(z) < price).sort((a, b) => mid(b) - mid(a)).slice(0, perSide);
    const above = zones.filter(z => mid(z) >= price).sort((a, b) => mid(a) - mid(b)).slice(0, perSide);
    return [...below, ...above];
  }

  // ------------------------------------------------------------ souhrn pro jeden pár
  // Signály se počítají jen z uzavřených svíček (poslední, rozpracovanou svíčku vynecháváme).
  function analyze(all) {
    const k = all.slice(0, -1);
    const n = k.length, lastI = n - 1;
    const closes = k.map(x => x.c);
    const don = donchianSignals(k);
    const fl = fvgTrades(k, 'long'), fs = fvgTrades(k, 'short');
    const e200 = ema(closes, 200), r = rsi(closes);
    const alerts = [];
    for (const ev of don.events.filter(e => e.i === lastI)) {
      alerts.push({
        id: `don-${ev.side}-${ev.kind}`, tested: ev.side === 'long', t: k[ev.i].t,
        title: ev.side === 'long'
          ? (ev.kind === 'entry' ? 'KOUPIT spot: průraz 55svíčkového maxima' : 'PRODAT spot: close pod 20svíčkovým minimem')
          : (ev.kind === 'entry' ? 'SHORT: průraz 55svíčkového minima' : 'Zavřít SHORT: close nad 20svíčkovým maximem'),
        strat: 'Donchian 55/20', price: ev.price,
      });
    }
    for (const [res, side] of [[fl, 'long'], [fs, 'short']]) {
      const L = side === 'long';
      if (res.pending && res.pending.setupI === lastI) {
        const p = res.pending;
        alerts.push({ id: `fvg-${side}-setup`, tested: L, t: k[lastI].t, strat: 'FVG pullback',
          title: `${L ? 'Nová býčí' : 'Nová medvědí'} FVG: limit ${L ? 'buy' : 'sell'} na ${fmt(p.entry)}, stop ${fmt(p.stop)}, cíl ${fmt(p.target)} (platí ${WAIT} svíček)`,
          price: p.entry });
      }
      const lastTr = res.trades[res.trades.length - 1];
      if (lastTr && lastTr.ei === lastI) alerts.push({ id: `fvg-${side}-fill`, tested: L, t: k[lastI].t, strat: 'FVG pullback',
        title: `${L ? 'LONG' : 'SHORT'} vstup: limit na FVG vyplněn za ${fmt(lastTr.epx)}, stop ${fmt(lastTr.stop)}, cíl ${fmt(lastTr.target)}`, price: lastTr.epx });
      if (lastTr && lastTr.xi === lastI) alerts.push({ id: `fvg-${side}-exit`, tested: L, t: k[lastI].t, strat: 'FVG pullback',
        title: `FVG ${L ? 'long' : 'short'} uzavřen (${lastTr.why}) za ${fmt(lastTr.xpx)}, výsledek ${(lastTr.ret * 100).toFixed(1)} %`, price: lastTr.xpx });
    }
    return {
      k, all, don, fvgLong: fl, fvgShort: fs, ema200: e200, rsi: r,
      ema20: ema(closes, 20), ema50: ema(closes, 50),
      sr: srLevels(k, 2), fvgs: nearest(openFvgs(k, 20), closes[lastI], 2), obs: nearest(orderBlocks(k, 20), closes[lastI], 1),
      struct: structure(k), div: divergences(k, r),
      alerts, last: all[all.length - 1], lastClosed: k[lastI],
      trendUp: e200[lastI] !== null ? closes[lastI] > e200[lastI] : null,
    };
  }

  function fmt(p) {
    if (p == null || !isFinite(p)) return '–';
    const d = p >= 1000 ? 1 : p >= 10 ? 2 : p >= 1 ? 3 : p >= 0.01 ? 5 : 8;
    return p.toLocaleString('cs-CZ', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  // Velikost pozice: kolik koupit, aby ztráta při stopu (vč. poplatků) byla risk % kapitálu.
  function positionSize({ capital, riskPct, entry, stop, feePct }) {
    const risk = capital * riskPct / 100;
    const perUnit = Math.abs(entry - stop) + (entry + stop) * feePct / 100;
    if (!(perUnit > 0)) return null;
    const qty = risk / perUnit;
    const notional = qty * entry;
    return { qty, notional, risk, lev: notional / capital, stopPct: Math.abs(entry - stop) / entry * 100 };
  }

  const api = { divergences, sweeps12, sweepBos, SB, structure, nearest, ema, rsi, atr, donchian, donchianSignals, fvgList, fvgTrades, pivots, srLevels, openFvgs, orderBlocks, analyze, fmt, positionSize, WAIT, RR, MAX_HOLD };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Logic = api;
})(typeof self !== 'undefined' ? self : this);
