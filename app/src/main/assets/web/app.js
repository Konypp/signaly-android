{
'use strict';
const $ = id => document.getElementById(id);
const L = window.Logic, fmt = L.fmt;
const N = window.Native || null; // most do Androidu (v prohlížeči není)
const COST = 0.0015;

// ---------------------------------------------------------------- nastavení
const store = {
  get(k, d) { try { const v = localStorage.getItem('sig.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sig.' + k, JSON.stringify(v)); } catch {} },
};
const PERPS = ['SOL', 'NEAR', 'WIF', 'HYPE', 'PUMPFUN', 'UNI', 'POPCAT', 'INJ', 'FARTCOIN', 'WLD', 'TAO', 'LINK', 'FIL', 'ATOM', 'TIA', '1000PEPE', 'SEI', 'PENGU', '1000BONK', 'SUI', 'XRP', 'DOGE', 'BTC'];
const DEFAULT_WATCH = [
  { cat: 'spot', sym: 'BTCUSDT', alerts: true },
  ...['ZEC', ...PERPS].map(s => ({ cat: 'linear', sym: s + 'USDT', alerts: true })),
];
const S = {
  watch: store.get('watch', DEFAULT_WATCH),
  sel: store.get('sel2', { cat: 'linear', sym: 'BTCUSDT' }),
  tf: store.get('tf', 'D'),
  layers: store.get('layers2', { sig: true, struct: true, sr: true, ema200: true }),
  scanTfs: store.get('scanTfs', ['D']),
  shorts: store.get('shorts', true),
  tickers: { spot: {}, linear: {}, inverse: {} },
  summary: store.get('summary', {}),
  sort: store.get('sort', 'custom'),
  alarms: store.get('alarms', []),
  alarmsOff: store.get('alarmsOff', false),
  sb: store.get('sb', true),
  autoAlarm: store.get('autoAlarm', true),
};
// ZEC na Bybitu není na spotu, jen jako perp
for (const w of S.watch) if (w.cat === 'spot' && w.sym === 'ZECUSDT' && !S.watch.some(x => x.cat === 'linear' && x.sym === 'ZECUSDT')) w.cat = 'linear';
S.watch = S.watch.filter(w => !(w.cat === 'spot' && w.sym === 'ZECUSDT'));
const CAT = { spot: 'Spot', linear: 'Perp USDT', inverse: 'Inverse (USD)' };
const TFS = [['15', '15m'], ['60', '1h'], ['240', '4h'], ['720', '12h'], ['D', '1D'], ['W', '1T']];
const TF_NAME = Object.fromEntries(TFS);
const LAYERS = [['sig', 'Signály'], ['struct', 'Struktura'], ['sr', 'S/R'], ['ema200', 'EMA 200'], ['ema', 'EMA 50'], ['don', 'Donchian'], ['fvg', 'FVG'], ['ob', 'OB'], ['div', 'Divergence'], ['rsi', 'RSI']];
const key = w => w.cat + '|' + w.sym;
// horizont obchodu podle časového rámce: scalp (hodiny), mid term (dny), long term (týdny+)
const HZ = { s: 'Scalp', m: 'Mid term', l: 'Long term' };
const hzOf = tf => (tf === '15' || tf === '60') ? 's' : (tf === '240' || tf === '720') ? 'm' : 'l';
let logF = store.get('logF', 'all');
const hzTag = h => `<span class="hzt h-${h}">${HZ[h]}</span>`;
const BELL_ON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 22a2.5 2.5 0 0 0 2.4-2h-4.8A2.5 2.5 0 0 0 12 22zm7-6V11a7 7 0 0 0-5.5-6.8V3a1.5 1.5 0 0 0-3 0v1.2A7 7 0 0 0 5 11v5l-2 2v1h18v-1z"/></svg>';
const BELL_OFF = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M18 16v-5a6 6 0 0 0-12 0v5l-2 2h16zM10 20.5h4M4 4l16 16"/></svg>';
function saveWatch() {
  store.set('watch', S.watch);
  store.set('alarms', S.alarms);
  // automatické alarmy, které uživatel smazal nebo upravil: Android je nesmí znovu přidat
  const autoSeen = store.get('autoSeen', []), have = new Set(S.alarms.map(a => a.id));
  const autoDel = autoSeen.filter(id => !have.has(id));
  if (N) N.saveConfig(JSON.stringify({ watch: S.watch, tfs: S.scanTfs, shorts: S.shorts, sb: S.sb, autoAlarm: S.autoAlarm, autoDel, alarmsOff: S.alarmsOff, alarms: S.alarms.filter(a => !a.done) }));
}

// ---------------------------------------------------------------- data z Bybitu
// V Android aplikaci i přes server.py jde dotaz na /bybit/..., jinak přímo na api.bybit.com.
const BASES = location.protocol.startsWith('http') ? ['/bybit', 'https://api.bybit.com'] : ['https://api.bybit.com'];
let base = null;
async function api(path) {
  let lastErr;
  for (const b of (base ? [base] : BASES)) {
    try {
      const r = await fetch(b + path, { cache: 'no-store' });
      const j = await r.json();
      if (j.retCode !== 0) throw new Error(j.retMsg || 'Chyba Bybit API');
      base = b; $('err').style.display = 'none';
      return j.result;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}
function netErr(e) { $('err').textContent = 'Nepodařilo se načíst data z Bybitu: ' + (e && e.message || e) + '. Zkontroluj připojení.'; $('err').style.display = 'block'; }
const cache = {};
async function klines(cat, sym, tf) {
  const k0 = `${cat}|${sym}|${tf}`, c = cache[k0];
  if (c && Date.now() - c.at < 60e3) return c.k;
  const res = await api(`/v5/market/kline?category=${cat}&symbol=${encodeURIComponent(sym)}&interval=${tf}&limit=1000`);
  const k = res.list.map(r => ({ t: +r[0] / 1000, o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] })).reverse();
  cache[k0] = { at: Date.now(), k };
  return k;
}
async function loadTickers(cat) {
  const res = await api(`/v5/market/tickers?category=${cat}`);
  const m = {};
  for (const t of res.list) m[t.symbol] = t;
  S.tickers[cat] = m;
  return res.list;
}

// ---------------------------------------------------------------- pomocné
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
const TZ = -new Date().getTimezoneOffset() * 60;
function dstr(t, withTime) {
  const d = new Date(t * 1000);
  return d.toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric', year: '2-digit' }) + (withTime ? ' ' + d.toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' }) : '');
}
const num = (x, d = 1) => x.toFixed(d).replace('.', ',');
function pct(a, b) { return num((a / b - 1) * 100) + ' %'; }
function prec(p) { return p >= 1000 ? 1 : p >= 10 ? 2 : p >= 1 ? 3 : p >= 0.01 ? 5 : 8; }
function money(x) { return x >= 1e9 ? num(x / 1e9) + ' mld' : x >= 1e6 ? num(x / 1e6, 0) + ' mil' : num(x / 1e3, 0) + ' tis'; }

// ---------------------------------------------------------------- navigace
let view = 'vPairs';
function go(v) {
  if (v !== 'vChart' && typeof setAlMode === 'function' && alMode) setAlMode(false);
  if (v !== 'vChart' && typeof liveClose === 'function') liveClose();
  view = v;
  document.querySelectorAll('.view').forEach(x => x.classList.toggle('show', x.id === v));
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  if (v === 'vChart') show();
  if (v === 'vAlerts') renderAlerts();
  if (v === 'vAlarms') { renderAlerts(); renderAlarmTab(); }
  if (v === 'vSignals') { renderAlerts(); try { N && N.clearUnread && N.clearUnread(); } catch {} }
}
document.querySelector('nav').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) go(b.dataset.v); });
$('bBack').addEventListener('click', () => go('vPairs'));
window.goBack = () => { if ($('alSheet').classList.contains('show')) { closeSheet(); return true; } if (alMode) { setAlMode(false); return true; } if ($('picker').classList.contains('show')) { closePicker(); return true; } if (view !== 'vPairs') { go('vPairs'); return true; } return false; };
window.openAlerts = () => go('vSignals');
// timeframe zůstává poslední zvolený; jen klepnutí na signál v Signálech přepne na timeframe signálu
window.openPair = (cat, sym, tf) => { S.sel = { cat, sym }; if (tf && TF_NAME[tf]) S.tf = tf; store.set('sel2', S.sel); store.set('tf', S.tf); syncButtons(); go('vChart'); };

// ---------------------------------------------------------------- seznam párů
function renderBellAll() {
  const b = $('bBells'); if (!b) return;
  const anyOn = S.watch.some(w => w.alerts);
  b.style.display = S.watch.length ? '' : 'none';
  b.innerHTML = (anyOn ? BELL_OFF + ' Vypnout všechny' : BELL_ON + ' Zapnout všechny');
  b.setAttribute('aria-label', anyOn ? 'Vypnout upozornění u všech párů' : 'Zapnout upozornění u všech párů');
}
$('bBells').addEventListener('click', () => {
  const on = !S.watch.some(w => w.alerts);
  S.watch.forEach(w => { w.alerts = on; });
  saveWatch(); renderPairs();
  showToast(on ? 'Upozornění zapnuta u všech párů' : 'Upozornění vypnuta u všech párů (alarmy ceny běží dál)');
});
function renderPairs() {
  renderBellAll();
  if (!S.watch.length) { $('pairs').innerHTML = '<p class="empty">Seznam je prázdný. Klepni na „Upravit seznam“.</p>'; return; }
  $('pairs').innerHTML = ['linear', 'spot', 'inverse'].map(cat => {
    const ws = sorted(S.watch.filter(w => w.cat === cat));
    if (!ws.length) return '';
    const known = Object.keys(S.tickers[cat]).length > 0;
    return `<div class="sec">${CAT[cat]} · ${ws.length}</div>` + ws.map(w => {
      const t = S.tickers[cat][w.sym], s = S.summary[key(w)];
      const missing = known && !t ? `<span class="chip dn">na Bybitu není jako ${CAT[cat].toLowerCase()}</span>` : '';
      const nAl = S.alarms.filter(a => !a.done && a.cat === cat && a.sym === w.sym).length;
      const ch = t ? +t.price24hPcnt * 100 : null;
      const chipsD = s ? [
        s.donL ? `<span class="chip up">${cat === 'spot' ? 'trend: držet' : 'trend long'}</span>` : '', s.donS ? '<span class="chip dn">trend short</span>' : '',
        s.fvgL ? `<span class="chip ${s.fvgL === 'open' ? 'up' : 'wt'}">${cat === 'spot' ? (s.fvgL === 'open' ? 'FVG koupeno' : 'FVG limitní nákup') : 'FVG long ' + (s.fvgL === 'open' ? 'v obchodu' : 'limit')}</span>` : '',
        s.fvgS ? `<span class="chip ${s.fvgS === 'open' ? 'dn' : 'wt'}">FVG short ${s.fvgS === 'open' ? 'v obchodu' : 'limit'}</span>` : '',
      ].join('') : '';
      const chipSb = s && s.sb ? `<span class="chip ${s.sb === 'open' ? 'up' : 'wt'}">${s.sb === 'open' ? (cat === 'spot' ? 'SB koupeno' : 'SB v obchodu') : 'sweep 12h, čeká BOS'}</span>` : '';
      const chips = !s ? '' : (chipsD ? '<span class="hzt h-l mini">LT</span>' + chipsD : '') + (chipSb ? '<span class="hzt h-m mini">MT</span>' + chipSb : '')
        || '<span class="chip">bez signálu</span>';
      return `<div class="row" data-k="${esc(key(w))}"><b>${esc(w.sym)}</b>
        <span class="px">${t ? fmt(+t.lastPrice) : '…'}${ch != null ? `<small class="${ch >= 0 ? 'up' : 'dn'}">${ch >= 0 ? '+' : ''}${num(ch, 2)} %</small>` : ''}</span>
        <button class="bell ${w.alerts ? 'on' : ''}" data-bell="${esc(key(w))}" aria-label="Upozornění ${esc(w.sym)}">${w.alerts ? BELL_ON : BELL_OFF}</button>
        <span class="chips">${missing}${chips}${nAl ? `<span class="chip wt">alarm ${nAl}×</span>` : ''}</span></div>`;
    }).join('');
  }).join('');
}
function signalScore(w) {
  const s = S.summary[key(w)]; if (!s) return 0;
  return (s.fvgL === 'open' || s.fvgS === 'open' ? 4 : 0) + (s.fvgL || s.fvgS || s.sb ? 2 : 0) + (s.sb === 'open' ? 4 : 0) + (s.donL || s.donS ? 1 : 0);
}
function sorted(ws) {
  const t = w => S.tickers[w.cat][w.sym];
  if (S.sort === 'name') return ws.slice().sort((a, b) => a.sym.localeCompare(b.sym));
  if (S.sort === 'up') return ws.slice().sort((a, b) => (t(b) ? +t(b).price24hPcnt : -9) - (t(a) ? +t(a).price24hPcnt : -9));
  if (S.sort === 'down') return ws.slice().sort((a, b) => (t(a) ? +t(a).price24hPcnt : 9) - (t(b) ? +t(b).price24hPcnt : 9));
  if (S.sort === 'signal') return ws.slice().sort((a, b) => signalScore(b) - signalScore(a));
  return ws;
}
$('sortSel').value = S.sort;
$('sortSel').addEventListener('change', () => { S.sort = $('sortSel').value; store.set('sort', S.sort); renderPairs(); });

// Přesouvání: dlouhé podržení řádku a tažení (jen ve vlastním pořadí, v rámci jedné sekce).
let lp = null, drag = null, justDragged = false;
const scroller = $('vPairs');
function startDrag(row, y) {
  const cat = row.dataset.k.split('|')[0];
  const rows = [...document.querySelectorAll('#pairs .row')].filter(r => r.dataset.k.startsWith(cat + '|'));
  drag = { row, rows, from: rows.indexOf(row), to: rows.indexOf(row), y0: y, s0: scroller.scrollTop, h: row.offsetHeight, cat };
  row.classList.add('dragging');
  rows.forEach(r => { if (r !== row) r.style.transition = 'transform .15s'; });
  try { navigator.vibrate && navigator.vibrate(20); } catch {}
}
function moveDrag(y) {
  const top = scroller.getBoundingClientRect().top, bottom = scroller.getBoundingClientRect().bottom;
  if (y < top + 60) scroller.scrollTop -= 10; else if (y > bottom - 60) scroller.scrollTop += 10;
  const dy = y - drag.y0 + scroller.scrollTop - drag.s0;
  drag.row.style.transform = `translateY(${dy}px)`;
  drag.to = Math.max(0, Math.min(drag.rows.length - 1, drag.from + Math.round(dy / drag.h)));
  drag.rows.forEach((r, j) => {
    if (r === drag.row) return;
    const off = drag.from < j && j <= drag.to ? -drag.h : drag.to <= j && j < drag.from ? drag.h : 0;
    r.style.transform = off ? `translateY(${off}px)` : '';
  });
}
function endDrag() {
  const d = drag; drag = null; justDragged = true; setTimeout(() => justDragged = false, 80);
  if (d.to !== d.from) {
    const sub = S.watch.filter(w => w.cat === d.cat);
    const [m] = sub.splice(d.from, 1); sub.splice(d.to, 0, m);
    S.watch = ['linear', 'spot', 'inverse'].flatMap(c => c === d.cat ? sub : S.watch.filter(w => w.cat === c));
    saveWatch();
  }
  renderPairs();
}
function cancelLp() { if (lp) { clearTimeout(lp.timer); lp = null; } }
function pressStart(e, y) {
  const r = e.target.closest('.row');
  if (!r || e.target.closest('.bell')) return;
  if (S.sort !== 'custom') { lp = { y, timer: setTimeout(() => { lp = null; showToast('Přesouvat jde jen při řazení „Vlastní pořadí“.'); }, 500) }; return; }
  lp = { y, timer: setTimeout(() => { lp = null; startDrag(r, y); }, 450) };
}
$('pairs').addEventListener('touchstart', e => pressStart(e, e.touches[0].clientY), { passive: true });
$('pairs').addEventListener('touchmove', e => {
  const y = e.touches[0].clientY;
  if (drag) { e.preventDefault(); moveDrag(y); } else if (lp && Math.abs(y - lp.y) > 8) cancelLp();
}, { passive: false });
$('pairs').addEventListener('touchend', () => { cancelLp(); if (drag) endDrag(); });
$('pairs').addEventListener('touchcancel', () => { cancelLp(); if (drag) endDrag(); });
$('pairs').addEventListener('mousedown', e => pressStart(e, e.clientY));
window.addEventListener('mousemove', e => { if (drag) moveDrag(e.clientY); else if (lp && Math.abs(e.clientY - lp.y) > 8) cancelLp(); });
window.addEventListener('mouseup', () => { cancelLp(); if (drag) endDrag(); });
$('pairs').addEventListener('contextmenu', e => e.preventDefault());
let toastT;
function showToast(t) { $('toast').textContent = t; $('toast').classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('show'), 2500); }

$('pairs').addEventListener('click', e => {
  if (justDragged) return;
  const b = e.target.closest('[data-bell]');
  if (b) { const w = S.watch.find(x => key(x) === b.dataset.bell); w.alerts = !w.alerts; saveWatch(); renderPairs(); return; }
  const r = e.target.closest('[data-k]');
  if (r) { const [cat, sym] = r.dataset.k.split('|'); window.openPair(cat, sym); }
});
async function refreshPrices() {
  for (const cat of new Set(S.watch.map(w => w.cat))) { try { await loadTickers(cat); } catch (e) { netErr(e); } }
  renderPairs();
}

// ---------------------------------------------------------------- výběr párů
let pickCat = 'linear', pickRows = [], pickFirst = new Set();
$('pickCat').innerHTML = Object.entries(CAT).map(([c, n]) => `<button data-c="${c}">${n}</button>`).join('');
async function openPicker() {
  $('picker').classList.add('show');
  await loadPick();
}
function closePicker() { $('picker').classList.remove('show'); saveWatch(); renderPairs(); refreshPrices(); summarize(); }
async function loadPick() {
  document.querySelectorAll('#pickCat button').forEach(b => b.classList.toggle('on', b.dataset.c === pickCat));
  $('pickList').innerHTML = '<p class="empty">Načítám seznam z Bybitu…</p>';
  try {
    const list = await loadTickers(pickCat);
    pickRows = list.filter(t => pickCat === 'inverse' || /USDT$/.test(t.symbol)).sort((a, b) => +b.turnover24h - +a.turnover24h);
    if (pickCat === 'inverse') pickRows.forEach(t => t.turnover24h = +t.volume24h); // u inverse je objem v USD
    // zaškrtnuté páry nahoru (pořadí se drží, dokud se výběr nezavře nebo nepřepne)
    pickFirst = new Set(S.watch.filter(w => w.cat === pickCat).map(w => w.sym));
    pickRows.sort((a, b) => (pickFirst.has(b.symbol) - pickFirst.has(a.symbol)) || (+b.turnover24h - +a.turnover24h));
  } catch (e) { $('pickList').innerHTML = `<p class="empty">${esc(e.message || e)}</p>`; return; }
  renderPick();
}
function renderPick() {
  const q = $('pickQ').value.trim().toUpperCase();
  const on = new Set(S.watch.filter(w => w.cat === pickCat).map(w => w.sym));
  const rows = pickRows.filter(t => !q || t.symbol.includes(q)).slice(0, 150);
  const nSel = rows.filter(t => pickFirst.has(t.symbol)).length;
  $('pickList').innerHTML = rows.map((t, i) => (i === 0 && nSel ? `<div class="sec">Sledované · ${nSel}</div>` : '') + (i === nSel && nSel ? '<div class="sec">Ostatní podle objemu</div>' : '') + `<div class="prow"><label><input type="checkbox" data-s="${esc(t.symbol)}" ${on.has(t.symbol) ? 'checked' : ''}>
    <span><b>${esc(t.symbol)}</b><br><span class="small">objem 24 h ${money(+t.turnover24h)} USD</span></span>
    <span class="${+t.price24hPcnt >= 0 ? 'up' : 'dn'}" style="text-align:right">${fmt(+t.lastPrice)}<br><small>${num(+t.price24hPcnt * 100, 2)} %</small></span></label></div>`).join('') || '<p class="empty">Nic nenalezeno.</p>';
}
$('pickList').addEventListener('change', e => {
  const s = e.target.dataset.s; if (!s) return;
  if (e.target.checked) S.watch.push({ cat: pickCat, sym: s, alerts: true });
  else S.watch = S.watch.filter(w => !(w.cat === pickCat && w.sym === s));
  saveWatch();
});
$('pickCat').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (b) { pickCat = b.dataset.c; loadPick(); } });
$('pickQ').addEventListener('input', renderPick);
$('bTop').addEventListener('click', () => {
  const top = pickRows.slice().sort((a, b) => +b.turnover24h - +a.turnover24h).slice(0, 10);
  for (const t of top) if (!S.watch.some(w => w.cat === pickCat && w.sym === t.symbol)) S.watch.push({ cat: pickCat, sym: t.symbol, alerts: true });
  saveWatch(); renderPick();
});
$('bEdit').addEventListener('click', openPicker);
$('bPickClose').addEventListener('click', closePicker);

// ---------------------------------------------------------------- graf
const chartOpts = {
  layout: { background: { color: '#0e1116' }, textColor: '#8b95a3' },
  grid: { vertLines: { color: '#171c24' }, horzLines: { color: '#171c24' } },
  rightPriceScale: { borderColor: '#252c36' },
  timeScale: { borderColor: '#252c36', timeVisible: true, rightOffset: 6 },
  crosshair: { mode: 0 }, autoSize: true,
};
const chart = LightweightCharts.createChart($('chart'), chartOpts);
const candles = chart.addCandlestickSeries({ upColor: '#1fbf75', downColor: '#f0475a', borderVisible: false, wickUpColor: '#1fbf75', wickDownColor: '#f0475a' });
// ---- vzhled grafu (barvy svíček, pozadí, mřížka, objem)
const THEMES = {
  'Výchozí': { up: '#1fbf75', dn: '#f0475a', wu: '#1fbf75', wd: '#f0475a', bg: '#0e1116', hollow: false, grid: true, vol: true },
  'Klasické': { up: '#26a69a', dn: '#ef5350', wu: '#26a69a', wd: '#ef5350', bg: '#131722', hollow: false, grid: true, vol: true },
  'Modrá / oranžová': { up: '#2e8cff', dn: '#ff8a1f', wu: '#2e8cff', wd: '#ff8a1f', bg: '#0e1116', hollow: false, grid: true, vol: true },
  'Černobílé': { up: '#e6e9ee', dn: '#5b6573', wu: '#e6e9ee', wd: '#5b6573', bg: '#000000', hollow: true, grid: false, vol: false },
};
let TH = { ...THEMES['Výchozí'], ...store.get('theme', {}) };
const hexA = (h, a) => { const n = parseInt(h.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
const volCol = x => x.c >= x.o ? hexA(TH.up, .25) : hexA(TH.dn, .25);
function applyTheme() {
  candles.applyOptions({ upColor: TH.hollow ? 'rgba(0,0,0,0)' : TH.up, downColor: TH.dn, borderVisible: TH.hollow, borderUpColor: TH.up, borderDownColor: TH.dn, wickUpColor: TH.wu, wickDownColor: TH.wd });
  const g = { vertLines: { color: TH.grid ? '#171c24' : 'rgba(0,0,0,0)' }, horzLines: { color: TH.grid ? '#171c24' : 'rgba(0,0,0,0)' } };
  for (const c of [chart, rsiChart]) c.applyOptions({ layout: { background: { color: TH.bg } }, grid: g });
  if (typeof vol !== 'undefined') vol.applyOptions({ visible: TH.vol });
  if (typeof A !== 'undefined' && A) setData(A);
}
const vol = chart.addHistogramSeries({ priceScaleId: 'v', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
chart.priceScale('v').applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
const line = (color, w = 1, style = 0) => chart.addLineSeries({ color, lineWidth: w, lineStyle: style, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false });
const sE50 = line('#c58cff'), sE200 = line('#ffffff', 2);
const sDhi = line('#1fbf75', 1, 2), sDlo = line('#f0475a', 1, 2);
const rsiChart = LightweightCharts.createChart($('rsiBox'), { ...chartOpts, timeScale: { ...chartOpts.timeScale, visible: false } });
const sRsi = rsiChart.addLineSeries({ color: '#ffb400', lineWidth: 1, priceLineVisible: false });
[70, 30].forEach(v => sRsi.createPriceLine({ price: v, color: '#3a4554', lineStyle: 2, lineWidth: 1, axisLabelVisible: false }));
// divergence: 2bodové čáry v grafu ceny i v RSI (poslední 2 bull + 2 bear)
const divOpts = c => ({ color: c, lineWidth: 2, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null });
const divMain = [0, 1, 2, 3].map(() => chart.addLineSeries(divOpts('#1fbf75'))), divRsi = [0, 1, 2, 3].map(() => rsiChart.addLineSeries(divOpts('#1fbf75')));
function lastDivs(a) {
  if (!a.div) return [];
  const n = a.k.length;
  return [...a.div.filter(d => d.type === 'bull').slice(-2), ...a.div.filter(d => d.type === 'bear').slice(-2)].filter(d => d.b >= n - 200);
}
let syncing = false;
let spanLock = false, spanT;
chart.timeScale().subscribeVisibleLogicalRangeChange(r => { if (r && !spanLock) { clearTimeout(spanT); spanT = setTimeout(() => store.set('span', Math.round(r.to - r.from)), 300); } });
chart.timeScale().subscribeVisibleLogicalRangeChange(r => { if (r && !syncing && S.layers.rsi) { syncing = true; rsiChart.timeScale().setVisibleLogicalRange(r); syncing = false; } });
rsiChart.timeScale().subscribeVisibleLogicalRangeChange(r => { if (r && !syncing) { syncing = true; chart.timeScale().setVisibleLogicalRange(r); syncing = false; } });
let priceLines = [], A = null;
const showShorts = () => S.sel.cat !== 'spot';

function setData(a) {
  const k = a.all, T = x => x.t + TZ;
  candles.applyOptions({ priceFormat: { type: 'price', precision: prec(a.last.c), minMove: 1 / 10 ** prec(a.last.c) } });
  candles.setData(k.map(x => ({ time: T(x), open: x.o, high: x.h, low: x.l, close: x.c })));
  vol.setData(k.map(x => ({ time: T(x), value: x.v, color: volCol(x) })));
  const ser = (arr, on) => on ? arr.map((v, i) => v == null ? { time: T(a.k[i]) } : { time: T(a.k[i]), value: v }) : [];
  sE50.setData(ser(a.ema50, S.layers.ema)); sE200.setData(ser(a.ema200, S.layers.ema200));
  sDhi.setData(ser(a.don.entryHi, S.layers.don)); sDlo.setData(ser(a.don.exitLo, S.layers.don));
  sRsi.setData(ser(a.rsi, true));
  $('rsiBox').classList.toggle('hide', !S.layers.rsi);
  // Jen relevantní značky: denní strategie na 1D/12h, sweep strategie na 12h/1h,
  // a jen poslední událost, pokud je čerstvá (posledních RECENT svíček) nebo pořád aktivní.
  const m = [], n = a.k.length, RECENT = 15;
  const fresh = i => i != null && i >= n - RECENT;
  // signály se skenují na všech timeframech, takže značky platných signálů ukazujeme na každém
  if (S.layers.sig) {
    for (const side of ['long', 'short']) {
      if (side === 'short' && !showShorts()) continue;
      const e = [...a.don.events].reverse().find(x => x.side === side);
      const inPos = side === 'long' ? a.don.long : a.don.short;
      if (e && inPos && e.kind === 'entry') {
        const Lg = side === 'long', en = e.kind === 'entry';
        m.push({ time: T(a.k[e.i]), position: (Lg === en) ? 'belowBar' : 'aboveBar', color: Lg ? '#1fbf75' : '#f0475a', shape: (Lg === en) ? 'arrowUp' : 'arrowDown', text: `Donchian ${en ? (Lg ? (S.sel.cat === 'spot' ? 'koupit' : 'long') : 'short') : (S.sel.cat === 'spot' ? 'prodat' : 'výstup')}` });
      }
      const res = side === 'long' ? a.fvgLong : a.fvgShort, t = res.trades[res.trades.length - 1];
      if (t && res.open === t) {
        m.push({ time: T(a.k[t.ei]), position: side === 'long' ? 'belowBar' : 'aboveBar', color: '#ffb400', shape: 'circle', text: S.sel.cat === 'spot' ? 'FVG koupit' : 'FVG ' + side });
      } else if (res.pending) {
        // čekající limit (nová FVG): značka na svíčce setupu s cenou vstupu
        const p = res.pending, Lg = side === 'long';
        m.push({ time: T(a.k[p.setupI]), position: Lg ? 'belowBar' : 'aboveBar', color: '#ffb400', shape: Lg ? 'arrowUp' : 'arrowDown', text: `${S.sel.cat === 'spot' ? 'FVG limit nákup' : 'FVG ' + side + ' limit'} ${fmt(p.entry)}` });
      }
    }
  }
  const sb = a.sb && a.sb.r;
  if (S.layers.sig && sb && (S.tf === '720' || S.tf === '60')) {
    const t = sb.trades[sb.trades.length - 1], now = a.last.t, recentT = S.tf === '60' ? 48 * 3600 : 10 * 86400;
    if (S.tf === '720') { const sw = sb.active ? sb.active.sweep : sb.open ? sb.open.sweep : null; if (sw) m.push({ time: sw.t + TZ, position: 'belowBar', color: '#c58cff', shape: 'arrowUp', text: 'sweep' }); }
    if (t && sb.open === t) {
      m.push({ time: (S.tf === '60' ? t.et : Math.floor(t.et / 43200) * 43200) + TZ, position: 'belowBar', color: '#c58cff', shape: 'arrowUp', text: S.sel.cat === 'spot' ? 'SB koupit' : 'SB long' });
      if (t.xi != null && S.tf === '60') m.push({ time: t.xt + TZ, position: 'aboveBar', color: t.ret > 0 ? '#1fbf75' : '#f0475a', shape: 'square', text: num(t.ret * 100) + ' %' });
    }
  }
  m.sort((x, y) => x.time - y.time);
  const ds = S.layers.div ? lastDivs(a) : [];
  for (let j = 0; j < 4; j++) {
    const d = ds[j], col = d && (d.type === 'bull' ? '#1fbf75' : '#f0475a');
    if (d) {
      divMain[j].applyOptions({ color: col }); divRsi[j].applyOptions({ color: col });
      divMain[j].setData([{ time: T(a.k[d.a]), value: d.pa }, { time: T(a.k[d.b]), value: d.pb }]);
      divRsi[j].setData([{ time: T(a.k[d.ia]), value: d.ra }, { time: T(a.k[d.ib]), value: d.rb }]);
      m.push({ time: T(a.k[d.b]), position: d.type === 'bull' ? 'belowBar' : 'aboveBar', color: col, shape: 'circle', text: d.type === 'bull' ? 'bull div' : 'bear div' });
    } else { divMain[j].setData([]); divRsi[j].setData([]); }
  }
  m.sort((x, y) => x.time - y.time);
  const have = new Set(k.map(x => x.t + TZ));
  candles.setMarkers(m.filter(x => have.has(x.time)));
  priceLines.forEach(p => candles.removePriceLine(p)); priceLines = [];
  const pl = (price, color, title) => priceLines.push(candles.createPriceLine({ price, color, title, lineWidth: 1, lineStyle: 0, axisLabelVisible: true }));
  if (S.layers.sig) for (const [res, side] of [[a.fvgLong, 'long'], [a.fvgShort, 'short']]) {
    if (side === 'short' && !showShorts()) continue;
    const x = res.open || res.pending;
    if (!x) continue;
    pl(x.epx ?? x.entry, '#ffb400', res.open ? 'vstup' : 'limit'); pl(x.stop, '#f0475a', 'stop'); pl(x.target, '#1fbf75', 'cíl');
  }
  // Donchian: vstup a posuvný výstup (pevný cíl nemá)
  if (S.layers.sig) for (const side of ['long', 'short']) {
    if (side === 'short' && !showShorts()) continue;
    if (!(side === 'long' ? a.don.long : a.don.short)) continue;
    const e = [...a.don.events].reverse().find(x => x.side === side && x.kind === 'entry'); if (!e) continue;
    const k20 = a.k.slice(-20), ex = side === 'long' ? Math.min(...k20.map(x => x.l)) : Math.max(...k20.map(x => x.h));
    pl(e.price, '#e6e9ee', 'Donchian vstup');
    priceLines.push(candles.createPriceLine({ price: ex, color: '#f0475a', title: 'výstup (posuvný)', lineWidth: 1, lineStyle: 2, axisLabelVisible: true }));
  }
  if (S.layers.sig && sb && (S.tf === '60' || S.tf === '720')) {
    if (sb.open) { pl(sb.open.epx, '#c58cff', 'SB vstup'); pl(sb.open.stop, '#f0475a', 'SB stop'); pl(sb.open.target, '#1fbf75', 'SB cíl'); }
    else if (sb.active) { pl(sb.active.sweep.low, '#c58cff', 'sweep low'); if (sb.active.ref) pl(sb.active.ref.p, '#c58cff', 'BOS nad'); }
  }
  $('legend').innerHTML = [S.layers.ema ? '<span style="color:#c58cff">EMA 50</span>' : '', S.layers.ema200 ? '<span style="color:#fff">EMA 200</span>' : ''].filter(Boolean).join(' · ') + (S.layers.don ? ' · <span style="color:#1fbf75">55 max</span> · <span style="color:#f0475a">20 min</span>' : '');
}

const ov = $('ov'), ctx = ov.getContext('2d');
function drawZones() {
  requestAnimationFrame(drawZones);
  if (view !== 'vChart') return;
  const box = $('chartBox'), dpr = window.devicePixelRatio || 1, W = box.clientWidth, H = box.clientHeight;
  if (ov.width !== Math.round(W * dpr) || ov.height !== Math.round(H * dpr)) { ov.width = Math.round(W * dpr); ov.height = Math.round(H * dpr); ov.style.width = W + 'px'; ov.style.height = H + 'px'; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  if (!A) return;
  const right = W - chart.priceScale('right').width();
  const X = i => chart.timeScale().logicalToCoordinate(i), Y = p => candles.priceToCoordinate(p);
  ctx.font = '10px system-ui, sans-serif';
  const rect = (i0, top, bot, fill, stroke, label) => {
    let x0 = X(i0); const y0 = Y(top), y1 = Y(bot);
    if (x0 == null || y0 == null || y1 == null) return;
    x0 = Math.max(0, x0); if (x0 >= right) return;
    const h = Math.max(2, y1 - y0);
    ctx.fillStyle = fill; ctx.fillRect(x0, y0, right - x0, h);
    if (stroke) { ctx.strokeStyle = stroke; ctx.strokeRect(x0 + .5, y0 + .5, right - x0 - 1, h - 1); }
    if (label) { ctx.fillStyle = stroke || '#aab3bf'; ctx.textAlign = 'right'; ctx.fillText(label, right - 4, y0 + Math.min(h, 12) - 2); }
  };
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, right, H); ctx.clip();
  if (S.layers.sr) for (const l of A.sr) { const pad = (l.hi - l.lo) < l.price * 0.002 ? l.price * 0.001 : 0; const sup = l.type === 'support'; rect(l.first, l.hi + pad, l.lo - pad, sup ? 'rgba(31,191,117,.12)' : 'rgba(240,71,90,.12)', sup ? 'rgba(31,191,117,.7)' : 'rgba(240,71,90,.7)', `${sup ? 'Support' : 'Rezistence'} ${l.touches}×`); }
  if (S.layers.ob) for (const o of A.obs) rect(o.i, o.top, o.bot, o.side === 'long' ? 'rgba(0,200,200,.12)' : 'rgba(255,140,40,.12)', o.side === 'long' ? 'rgba(0,200,200,.7)' : 'rgba(255,140,40,.7)', o.side === 'long' ? 'OB ↑' : 'OB ↓');
  if (S.layers.struct) for (const e of A.struct.events.slice(-3)) {
    const x0 = X(e.from), x1 = X(e.i), y = Y(e.price);
    if (x0 == null || x1 == null || y == null || x1 < 0) continue;
    const col = e.dir === 'up' ? '#1fbf75' : '#f0475a';
    ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(x0, y + .5); ctx.lineTo(x1, y + .5); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = col; ctx.textAlign = 'center';
    ctx.font = (e.type === 'CHoCH' ? '600 ' : '') + '10px system-ui, sans-serif';
    ctx.fillText(e.type, (x0 + x1) / 2, e.dir === 'up' ? y - 3 : y + 11);
    ctx.font = '10px system-ui, sans-serif';
  }
  if (S.layers.fvg) for (const f of A.fvgs) rect(f.start, f.top, f.bot, f.side === 'long' ? 'rgba(31,191,117,.16)' : 'rgba(240,71,90,.16)', null, f.side === 'long' ? 'FVG ↑' : 'FVG ↓');
  ctx.restore();
  // čáry alarmů (aktivní pro zobrazený pár + právě tažený/nový)
  const lines = S.alarms.filter(a => !a.done && a.cat === S.sel.cat && a.sym === S.sel.sym && (!alEdit || alEdit.id !== a.id)).map(a => ({ price: a.price, hot: false, act: actOf(a) }));
  if (alEdit) lines.push({ price: alEdit.price, hot: true });
  ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'left';
  for (const l of lines) {
    const y = Y(l.price); if (y == null || y < 0 || y > H) continue;
    ctx.strokeStyle = l.hot ? '#ffffff' : '#ffb400'; ctx.lineWidth = l.hot ? 1.5 : 1; ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(0, Math.round(y) + .5); ctx.lineTo(right, Math.round(y) + .5); ctx.stroke(); ctx.setLineDash([]);
    const label = (l.act ? ACT[l.act].toLowerCase() + ' ' : 'alarm ') + fmt(l.price), tw = ctx.measureText(label).width + 10;
    ctx.fillStyle = l.hot ? '#ffffff' : '#ffb400'; ctx.fillRect(6, y - 9, tw, 18);
    ctx.fillStyle = '#0e1116'; ctx.fillText(label, 11, y + 4);
  }
}
requestAnimationFrame(drawZones);

// ---------------------------------------------------------------- alarmy v grafu
// Režim Alarm: klepnutí do grafu = nový alarm na té ceně, tažení čáry = posun, klepnutí na čáru = úprava.
let alMode = false, alEdit = null, alDown = null;
function setAlMode(on) {
  alMode = on;
  $('bAlMode').classList.toggle('on', on); $('bAlMode').setAttribute('aria-pressed', on);
  $('bAlMode').textContent = on ? 'Hotovo' : '+ Alarm';
  $('alLayer').classList.toggle('on', on); $('alHint').classList.toggle('on', on);
  chart.applyOptions({ handleScroll: !on, handleScale: !on });
  if (!on) closeSheet();
}
$('bAlMode').addEventListener('click', () => setAlMode(!alMode));
function roundP(p) { const d = prec(p); return +p.toFixed(d); }
function lastPx() { return A && A.key === key(S.sel) + S.tf ? A.last.c : null; }
function priceAt(y) { const p = candles.coordinateToPrice(y); return p == null ? null : roundP(p); }
$('alLayer').addEventListener('pointerdown', e => {
  if (!A) return;
  const r = $('alLayer').getBoundingClientRect(), y = e.clientY - r.top;
  const mine = S.alarms.filter(a => !a.done && a.cat === S.sel.cat && a.sym === S.sel.sym);
  let hit = null, best = 16;
  for (const a of mine) { const ay = candles.priceToCoordinate(a.price); if (ay != null && Math.abs(ay - y) < best) { best = Math.abs(ay - y); hit = a; } }
  const p = hit ? hit.price : priceAt(y);
  if (p == null) return;
  alEdit = { id: hit ? hit.id : null, price: p, note: hit ? hit.note || '' : '' };
  alDown = { y, moved: false, top: r.top };
  $('alLayer').setPointerCapture(e.pointerId);
  closeSheet(true);
});
$('alLayer').addEventListener('pointermove', e => {
  if (!alDown) return;
  const y = e.clientY - alDown.top;
  if (Math.abs(y - alDown.y) > 4) alDown.moved = true;
  if (alDown.moved) { const p = priceAt(y); if (p != null) alEdit.price = p; }
});
$('alLayer').addEventListener('pointerup', () => { if (!alDown) return; alDown = null; openSheet(); });
$('alLayer').addEventListener('pointercancel', () => { alDown = null; alEdit = null; });
function dirFor(price) { const l = lastPx(); return l != null && price < l ? 'below' : 'above'; }
function sheetDir() {
  const p = parseFloat(String($('alShPrice').value).replace(',', '.'));
  if (p > 0 && alEdit) alEdit.price = p;
  $('alShDir').textContent = p > 0 ? (dirFor(p) === 'above' ? 'cena nad' : 'cena pod') + (lastPx() ? ` · teď ${fmt(lastPx())}` : '') : '';
}
function openSheet() {
  if (!alEdit) return;
  $('alShTitle').textContent = alEdit.id ? 'Upravit alarm' : 'Nový alarm';
  $('alShPrice').value = alEdit.price; $('alShNote').value = alEdit.note;
  const old = alEdit.id && S.alarms.find(x => x.id === alEdit.id);
  fillAct($('alShAct'), S.sel.cat, old ? actOf(old) : defAct(S.sel.cat, dirFor(alEdit.price)));
  $('alShDel').style.visibility = alEdit.id ? 'visible' : 'hidden';
  sheetDir(); $('alSheet').classList.add('show');
}
function closeSheet(keepEdit) { $('alSheet').classList.remove('show'); if (!keepEdit) alEdit = null; }
$('alShPrice').addEventListener('input', sheetDir);
$('alShCancel').addEventListener('click', () => closeSheet());
$('alShDel').addEventListener('click', () => {
  S.alarms = S.alarms.filter(a => a.id !== alEdit.id); saveWatch(); closeSheet(); renderAlarmBox(); showToast('Alarm smazán.');
});
$('alShSave').addEventListener('click', () => {
  const price = parseFloat(String($('alShPrice').value).replace(',', '.'));
  if (!(price > 0)) { showToast('Zadej cenu.'); return; }
  // nové id, aby aplikace na pozadí hlídala alarm znovu od teď
  const a = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), cat: S.sel.cat, sym: S.sel.sym, dir: dirFor(price), price, act: $('alShAct').value, note: $('alShNote').value.trim().slice(0, 60), created: Date.now() };
  if (alEdit.id) S.alarms = S.alarms.filter(x => x.id !== alEdit.id);
  S.alarms.push(a); saveWatch(); closeSheet(); renderAlarmBox(); renderPairs();
  showToast(`Alarm: ${ALARM_DIR[a.dir].toLowerCase()} ${fmt(price)}`);
});

// ---------------------------------------------------------------- karty
const BT = {
  don: 'Backtest BTC 1D 2018–2026 (long): CAGR 23 %, Sharpe 0,72, max. propad −53 %, ~2,5 obchodu/rok.',
  fvg: 'Backtest BTC 1D 2018–2026 (long, cíl 2R): CAGR 14 %, Sharpe 0,77, max. propad −25 %, ~17 obchodů/rok, úspěšnost 33 %. Citlivé na poplatky.',
};
function sideStats(a, side) {
  let eq = 1, n = 0, open = null;
  for (const e of a.don.events.filter(e => e.side === side)) {
    if (e.kind === 'entry') open = e.price;
    else if (open) { eq *= (side === 'long' ? e.price / open : open / e.price) * (1 - COST) ** 2; n++; open = null; }
  }
  if (open) { eq *= (side === 'long' ? a.lastClosed.c / open : open / a.lastClosed.c) * (1 - COST) ** 2; n++; }
  const ft = (side === 'long' ? a.fvgLong : a.fvgShort).trades.filter(t => t.xi != null);
  return { don: { n, r: eq - 1 }, fvg: { n: ft.length, r: ft.reduce((e, t) => e * (1 + t.ret - 2 * COST), 1) - 1, win: ft.length ? ft.filter(t => t.ret > 2 * COST).length / ft.length : 0 } };
}
// ---- vstup za market cenu: má smysl vstoupit hned, za aktuální cenu?
// Porovná aktuální cenu s plánovaným vstupem, spočítá R:R ke stopu a cíli signálu (s poplatky taker na obě strany).
function mktEval(side, entry, stop, target, px, cat) {
  if (!(px > 0) || !(stop > 0)) return null;
  const L = side === 'long', fee = (cat === 'spot' ? 0.1 : 0.055) * 2 / 100 * px;
  const worse = (L ? px - entry : entry - px) / entry * 100; // o kolik % je market horší (+) / lepší (−) než plánovaný vstup
  const wTxt = Math.abs(worse) < 0.05 ? 'na úrovni vstupu' : `o ${num(Math.abs(worse), 2)} % ${worse > 0 ? 'hůř' : 'líp'} než vstup ${fmt(entry)}`;
  if (L ? px <= stop : px >= stop) return { cls: 'dn', short: 'za stopem', txt: `Za market ${fmt(px)} je cena už za stopem ${fmt(stop)}. Nevstupovat.` };
  if (target != null && (L ? px >= target : px <= target)) return { cls: 'dn', short: 'za cílem', txt: `Za market ${fmt(px)} je cena už za cílem ${fmt(target)}. Pozdě.` };
  const risk = Math.abs(px - stop) + fee, riskPct = Math.abs(px - stop) / px * 100;
  if (target != null) {
    const rr = (Math.abs(target - px) - fee) / risk;
    const cls = rr >= 1.5 ? 'up' : rr >= 1 ? 'wt' : 'dn';
    const verdict = rr >= 1.5 ? 'vstup za market dává smysl' : rr >= 1 ? 'hraniční, lepší počkat na limit' : 'nevyplatí se, počkat na limit';
    return { cls, short: `R:R ${num(rr, 1)}`, txt: `Za market ${fmt(px)} (${wTxt}): stop ${num(riskPct, 2)} % daleko, R:R ${num(rr, 1)} (plán ${num(Math.abs(target - entry) / Math.abs(entry - stop), 1)}). ${verdict[0].toUpperCase() + verdict.slice(1)}.` };
  }
  // bez pevného cíle (Donchian): kolik plánovaného rizika už cena ujela
  const plan = Math.abs(entry - stop), ran = (L ? px - entry : entry - px) / plan;
  const cls = ran <= 0.25 ? 'up' : ran <= 0.5 ? 'wt' : 'dn';
  const verdict = ran <= 0.25 ? 'vstup za market dává smysl' : ran <= 0.5 ? 'cena už ujela, menší pozice' : 'cena moc ujela, raději nevstupovat';
  return { cls, short: ran <= 0.25 ? 'market OK' : ran <= 0.5 ? 'ujelo' : 'moc ujelo', txt: `Za market ${fmt(px)} (${wTxt}): stop ${num(riskPct, 2)} % daleko, cena ujela ${num(Math.max(0, ran) * 100, 0)} % plánovaného rizika. ${verdict[0].toUpperCase() + verdict.slice(1)}. Pevný cíl není, výstup se posouvá (teď ${fmt(stop)}).` };
}
const mktP = e => e ? `<p class="mkt ${e.cls}">${e.txt}</p>` : '';
const hist = (r, n) => `<span class="${r >= 0 ? 'up' : 'dn'}">${num(r * 100, 0)} %</span> za ${n} obchodů`;
function donCard(a, side) {
  const k = a.k, i = k.length - 1, last = a.lastClosed.c, Lg = side === 'long', st = sideStats(a, side);
  const hi55 = Math.max(...k.slice(-55).map(x => x.h)), lo55 = Math.min(...k.slice(-55).map(x => x.l));
  const hi20 = Math.max(...k.slice(-20).map(x => x.h)), lo20 = Math.min(...k.slice(-20).map(x => x.l));
  const inPos = Lg ? a.don.long : a.don.short;
  const ev = [...a.don.events].reverse().find(e => e.side === side);
  const spot = S.sel.cat === 'spot';
  const body = inPos
    ? `<div class="state ${Lg ? 'up' : 'dn'}">V pozici ${Lg ? 'LONG' : 'SHORT'} od ${dstr(k[ev.i].t)} (vstup ${fmt(ev.price)}, ${Lg ? pct(last, ev.price) : pct(ev.price, last)})</div><p>${Lg ? (spot ? 'Prodat' : 'Zavřít long') : 'Zavřít short'}, až se svíčka zavře ${Lg ? 'pod' : 'nad'} <b>${fmt(Lg ? lo20 : hi20)}</b>.</p>`
      + (() => { const ex = Lg ? lo20 : hi20, lock = (Lg ? ex - ev.price : ev.price - ex) / ev.price * 100;
          return `<p class="small"><b>Cíl:</b> pevný cíl Donchian nemá. Zisk se nechává běžet a výstup se posouvá za cenou (${Lg ? 'nejnižší low' : 'nejvyšší high'} posledních 20 svíček, teď ${fmt(ex)}). ${lock >= 0 ? `Při výstupu teď by zůstalo zamčeno <b class="up">+${num(lock, 1)} %</b>.` : `Výstup je zatím ${num(-lock, 1)} % pod vstupem (ztráta, pokud se trend otočí).`} V backtestu dělal většinu zisku malý počet dlouhých trendů.</p>`; })()
      + mktP(mktEval(side, ev.price, Lg ? lo20 : hi20, null, a.last.c, S.sel.cat))
    : `<div class="state">Mimo trh, čekat</div><p>${Lg ? (spot ? 'Koupit' : 'Long') : 'Short'}, až se svíčka zavře ${Lg ? 'nad' : 'pod'} <b>${fmt(Lg ? hi55 : lo55)}</b> (${pct(Lg ? hi55 : lo55, last)} od ceny). Stop/výstup: close ${Lg ? 'pod' : 'nad'} 20svíčkovým ${Lg ? 'minimem' : 'maximem'}. Pevný cíl není, výstup se posouvá za cenou.</p>`;
  return `<div class="card"><h3>${hzTag(hzOf(S.tf))} Donchian 55/20 ${Lg ? 'long' : 'short'} · ${TF_NAME[S.tf]} ${Lg ? '<span class="badge bt">backtestováno</span>' : '<span class="badge nt">netestováno</span>'}</h3>${body}
    ${Lg ? `<p class="small">${BT.don}</p>` : ''}<p class="small">Na tomto páru a rámci od ${dstr(k[0].t)}: ${hist(st.don.r, st.don.n)}.</p></div>`;
}
function fvgCard(a, side) {
  const k = a.k, i = k.length - 1, Lg = side === 'long', f = Lg ? a.fvgLong : a.fvgShort, st = sideStats(a, side);
  let body = `<div class="state">Žádný aktivní setup</div><p>Čeká se na novou ${Lg ? 'býčí' : 'medvědí'} FVG (mezera větší než 0,4 %).</p>`;
  if (f.open) body = `<div class="state ${Lg ? 'up' : 'dn'}">V obchodu ${Lg ? 'LONG' : 'SHORT'} od ${dstr(k[f.open.ei].t)}</div><p>Vstup ${fmt(f.open.epx)}, stop <b>${fmt(f.open.stop)}</b>, cíl <b>${fmt(f.open.target)}</b>. Zavřít nejpozději ${f.open.expiresI - i} svíček od teď.</p>` + mktP(mktEval(side, f.open.epx, f.open.stop, f.open.target, a.last.c, S.sel.cat));
  else if (f.pending) {
    // signál se počítá z uzavřených svíček; živá (neuzavřená) svíčka už mohla limit zasáhnout
    const lv = a.last, hit = lv && (Lg ? lv.l <= f.pending.entry : lv.h >= f.pending.entry);
    body = `<div class="state" style="color:var(--warn)">Limit ${Lg ? 'buy' : 'sell'} ${fmt(f.pending.entry)}</div><p>Stop <b>${fmt(f.pending.stop)}</b>, cíl <b>${fmt(f.pending.target)}</b>. Platí ještě ${f.pending.expiresI - i} svíček.</p>`
      + mktP(mktEval(side, f.pending.entry, f.pending.stop, f.pending.target, a.last.c, S.sel.cat))
      + (hit ? `<p class="small" style="color:var(--warn)">Aktuální (neuzavřená) svíčka už limit ${fmt(f.pending.entry)} zasáhla, cena je teď ${fmt(lv.c)}. Vstup se potvrdí po jejím zavření.</p>` : '');
  }
  const recent = f.trades.filter(t => t.xi != null).slice(-3).reverse().map(t => `<tr><td>${dstr(k[t.ei].t)} → ${t.why}</td><td class="${t.ret > 0 ? 'up' : 'dn'}">${num(t.ret * 100)} %</td></tr>`).join('');
  return `<div class="card"><h3>${hzTag(hzOf(S.tf))} FVG pullback ${Lg ? 'long' : 'short'} · ${TF_NAME[S.tf]} ${Lg ? '<span class="badge bt">backtestováno</span>' : '<span class="badge nt">netestováno</span>'}</h3>${body}
    ${recent ? `<table>${recent}</table>` : ''}${Lg ? `<p class="small">${BT.fvg}</p>` : ''}<p class="small">Na tomto páru a rámci: ${hist(st.fvg.r, st.fvg.n)}, úspěšnost ${num(st.fvg.win * 100, 0)} %.</p></div>`;
}
async function sbData(cat, sym) {
  const k12 = (await klines(cat, sym, '720')).slice(0, -1), k1 = (await klines(cat, sym, '60')).slice(0, -1);
  return { r: L.sweepBos(k12, k1), k1, k12 };
}
function sbCard(d) {
  if (!S.sb) return '';
  if (!d) return '<div class="card"><h3>' + hzTag('m') + ' Sweep 12h → BOS 1h</h3><p class="small">Data se nepodařilo načíst.</p></div>';
  const r = d.r, now = d.k1[d.k1.length - 1];
  let body = '<div class="state">Čeká se na sweep 12h low</div><p>Hlídá se, kdy 12h svíčka podjede poslední 12h swing low a zavře zpět nad ním.</p>';
  if (r.open) body = `<div class="state up">V obchodu LONG od ${dstr(r.open.et, true)}</div><p>Vstup ${fmt(r.open.epx)}, stop <b>${fmt(r.open.stop)}</b>, cíl <b>${fmt(r.open.target)}</b> (2R). Časový limit 72 h.</p>` + mktP(A && mktEval('long', r.open.epx, r.open.stop, r.open.target, A.last.c, S.sel.cat));
  else if (r.active) {
    const sw = r.active.sweep;
    body = `<div class="state" style="color:#c58cff">Sweep ${dstr(sw.t, true)}: low ${fmt(sw.low)} pod swing low ${fmt(sw.level)}</div>
      <p>${r.active.ref ? `Vstup LONG, až se 1h svíčka zavře nad <b>${fmt(r.active.ref.p)}</b> (1h swing high).` : 'Čeká se, až se na 1h vytvoří swing high, jeho průraz bude vstup.'} Stop pod ${fmt(sw.low)}. Setup platí do ${dstr(r.active.expires, true)}, padá při close pod low sweepu.</p>`;
  }
  const done = r.trades.filter(t => t.xi != null);
  const recent = done.slice(-3).reverse().map(t => `<tr><td>${dstr(t.et, true)} → ${t.why}</td><td class="${t.ret > 0 ? 'up' : 'dn'}">${num(t.ret * 100)} %</td></tr>`).join('');
  const days = Math.round((now.t - d.k1[0].t) / 86400);
  const R = done.length ? done.reduce((x, t) => x + (t.xpx - t.epx) / (t.epx - t.stop), 0) / done.length : 0;
  return `<div class="card"><h3>${hzTag('m')} Sweep 12h → BOS 1h <span class="badge nt">bez výhody v backtestu</span></h3>${body}
    ${recent ? `<table>${recent}</table>` : ''}
    <p class="small">Backtest BTC 1h 2017–2026 (Bitstamp, 0,1 % na stranu): 146 obchodů, úspěšnost 41 %, průměr −0,03 R, celým kapitálem −6 % ročně, max. propad −51 %. Ve 27 variantách nastavení (swing, okno, cíl) průměr od −0,20 do +0,13 R, tedy kolem nuly.</p>
    <p class="small">Na tomto páru za posledních ${days} dní: ${done.length} obchodů${done.length ? `, průměr ${num(R, 2)} R` : ''}.</p></div>`;
}
// Spot: jen nákup a prodej, žádné long/short, páka ani short setupy.
const SPOT_WORDS = [['V pozici LONG', 'Koupeno'], ['V obchodu LONG', 'Koupeno'], ['Vstup LONG', 'Koupit'], ['Donchian 55/20 long', 'Donchian 55/20'],
  ['FVG pullback long', 'FVG pullback'], ['Limit buy', 'Limitní nákup'], ['(long)', '(spot)'], ['(long, cíl 2R)', '(cíl 2R)']];
function spotify(html) { if (S.sel.cat !== 'spot') return html; for (const [a, b] of SPOT_WORDS) html = html.split(a).join(b); return html; }
function renderCards(a) {
  const i = a.k.length - 1, last = a.lastClosed.c;
  const se = a.struct.events[a.struct.events.length - 1];
  const ctxRow = (a.trendUp == null ? 'Málo dat pro EMA 200.' : `Cena je <b class="${a.trendUp ? 'up' : 'dn'}">${a.trendUp ? 'nad' : 'pod'}</b> EMA 200, RSI ${a.rsi[i] != null ? a.rsi[i].toFixed(0) : '–'}.`)
    + (() => { const d = a.div && a.div[a.div.length - 1]; return d && d.b >= a.k.length - 30 ? `<br>Divergence: <b class="${d.type === 'bull' ? 'up' : 'dn'}">${d.type === 'bull' ? 'býčí (bull)' : 'medvědí (bear)'}</b> ${dstr(a.k[d.b].t)}, RSI ${d.ra.toFixed(0)} → ${d.rb.toFixed(0)}.` : ''; })()
    + (se ? `<br>Struktura: poslední zlom <b class="${se.dir === 'up' ? 'up' : 'dn'}">${se.type} ${se.dir === 'up' ? 'nahoru' : 'dolů'}</b> ${dstr(a.k[se.i].t)} přes ${fmt(se.price)}.` : '');
  $('cards').innerHTML = spotify((S.tf !== 'D' ? `<p class="small" style="color:var(--warn)">Backtest byl na denních svíčkách. Na ${TF_NAME[S.tf]} bude víc obchodů a poplatky ukrojí víc.</p>` : '')
    + (() => {
      // jen platné signály nahoře, ostatní strategie (bez aktivního signálu) sbalené
      const fa = r => !!(r.open || r.pending), sb = a.sb && a.sb.r;
      const list = [[S.sb ? sbCard(a.sb) : '', !!(sb && (sb.open || sb.active))], [donCard(a, 'long'), a.don.long], [fvgCard(a, 'long'), fa(a.fvgLong)]];
      if (showShorts()) list.push([donCard(a, 'short'), a.don.short], [fvgCard(a, 'short'), fa(a.fvgShort)]);
      const on = list.filter(x => x[0] && x[1]), off = list.filter(x => x[0] && !x[1]);
      return (on.length ? on.map(x => x[0]).join('') : '<div class="card"><h3>Platné signály</h3><p class="small">Na tomto páru a rámci teď žádný signál neplatí.</p></div>')
        + (off.length ? `<details class="card more"><summary>Bez platného signálu (${off.length}): na co se čeká</summary>${off.map(x => x[0]).join('')}</details>` : '');
    })()
    + `<div class="card"><h3>Zóny a kontext <span class="badge vis">jen vizuální</span></h3><p>${ctxRow}</p>
    <p class="small">Supporty (zeleně) a rezistence (červeně) s počtem dotyků, zlomy struktury (BOS = pokračování trendu, CHoCH = změna), order blocky, nevyplněné FVG a RSI divergence jsou orientační (divergence je netestovaná, potvrdí se až 3 svíčky po swingu). Zobrazují se jen ty nejbližší k ceně. Pravidla „order block + BOS“ a „liquidity sweep“ v backtestu prodělávala, signály z nich nejsou.</p>
    ${a.sr.length ? `<table>${a.sr.slice().sort((x, y) => y.price - x.price).map(l => `<tr><td class="${l.type === 'support' ? 'up' : 'dn'}">${l.type === 'support' ? 'Support' : 'Rezistence'} (${l.touches}×)</td><td>${fmt(l.price)} <span class="mute">${pct(l.price, last)}</span></td></tr>`).join('')}</table>` : ''}</div>`);
  const f = a.fvgLong.open || a.fvgLong.pending || (showShorts() && (a.fvgShort.open || a.fvgShort.pending));
  const lo20 = Math.min(...a.k.slice(-20).map(x => x.l)), hi55 = Math.max(...a.k.slice(-55).map(x => x.h));
  if (f) { $('cEntry').value = +(f.epx ?? f.entry).toPrecision(6); $('cStop').value = +f.stop.toPrecision(6); }
  else { $('cEntry').value = +(a.don.long ? last : hi55).toPrecision(6); $('cStop').value = +lo20.toPrecision(6); }
  calc();
}
function calc() {
  const fee = S.sel.cat === 'spot' ? 0.1 : 0.055;
  const r = L.positionSize({ capital: +$('cCap').value, riskPct: +$('cRisk').value, entry: +$('cEntry').value, stop: +$('cStop').value, feePct: fee });
  if (!r) { $('cOut').textContent = 'Zadej vstup a stop.'; return; }
  const cap = +$('cCap').value;
  $('cOut').innerHTML = `${+r.qty.toPrecision(4)} ks za ${fmt(r.notional)} USD<br><span class="small">Riziko ${num(r.risk, 2)} USD, stop ${num(r.stopPct)} % od vstupu${r.notional > cap ? (S.sel.cat === 'spot' ? '. Pozice je větší než kapitál, na spotu vezmi menší.' : `. Potřebná páka ${num(r.lev)}×.`) : ''}</span>`;
}
['cCap', 'cRisk', 'cEntry', 'cStop'].forEach(id => $(id).addEventListener('input', () => { store.set(id, $(id).value); calc(); }));
['cCap', 'cRisk'].forEach(id => { const v = store.get(id, null); if (v != null) $(id).value = v; });

// ---------------------------------------------------------------- přepínače grafu
$('tfs').innerHTML = TFS.map(([v, n]) => `<button data-tf="${v}">${n}</button>`).join('');
$('layers').innerHTML = LAYERS.map(([v, n]) => `<label class="lyr"><input type="checkbox" data-l="${v}"> ${n}</label>`).join('');
$('bLayers').addEventListener('click', e => { e.stopPropagation(); $('layers').classList.toggle('show'); });
document.addEventListener('click', e => { if (!e.target.closest('#layers') && e.target.id !== 'bLayers') $('layers').classList.remove('show'); });
function syncButtons() {
  document.querySelectorAll('[data-tf]').forEach(b => b.classList.toggle('on', b.dataset.tf === S.tf));
  document.querySelectorAll('[data-l]').forEach(b => { b.checked = !!S.layers[b.dataset.l]; });
  const nOn = LAYERS.filter(([v]) => S.layers[v]).length;
  $('bLayers').textContent = `Vrstvy (${nOn}) ▾`;
}
$('tfs').addEventListener('click', e => { const b = e.target.closest('[data-tf]'); if (b) { S.tf = b.dataset.tf; store.set('tf', S.tf); syncButtons(); show(); } });
$('layers').addEventListener('change', e => { const b = e.target.closest('[data-l]'); if (b) { S.layers[b.dataset.l] = !S.layers[b.dataset.l]; store.set('layers2', S.layers); syncButtons(); if (A) { setData(A); renderCards(A); } } });

// ---------------------------------------------------------------- živý graf (WebSocket Bybit)
// Při otevřeném grafu přichází každá změna poslední svíčky. Po zavření svíčky se signály přepočítají.
const WS_URL = { spot: 'wss://stream.bybit.com/v5/public/spot', linear: 'wss://stream.bybit.com/v5/public/linear', inverse: 'wss://stream.bybit.com/v5/public/inverse' };
const live = { ws: null, cat: null, topic: null, ok: false, ping: null, retry: 0, timer: null, lastMsg: 0 };
function liveStatus() {
  const on = live.ok && Date.now() - live.lastMsg < 30e3;
  $('liveDot').className = 'live ' + (on ? 'on' : live.ws ? 'wait' : 'off');
  $('liveDot').title = on ? 'Živá data' : 'Bez živých dat';
}
function liveClose() {
  clearInterval(live.ping); clearTimeout(live.timer);
  if (live.ws) { live.ws.onclose = null; try { live.ws.close(); } catch {} }
  live.ws = null; live.ok = false; live.topic = null; liveStatus();
}
function liveWanted() { return view === 'vChart' && !document.hidden && A; }
function liveSub() {
  if (!liveWanted()) { liveClose(); return; }
  const cat = S.sel.cat, topic = `kline.${S.tf}.${S.sel.sym}`;
  if (live.ws && live.cat === cat && live.topic === topic) return;
  if (live.ws && live.cat === cat && live.ok) {
    if (live.topic) live.ws.send(JSON.stringify({ op: 'unsubscribe', args: [live.topic] }));
    live.ws.send(JSON.stringify({ op: 'subscribe', args: [topic] })); live.topic = topic; return;
  }
  liveClose();
  let ws;
  try { ws = new WebSocket(WS_URL[cat]); } catch { return; }
  live.ws = ws; live.cat = cat; live.topic = topic; liveStatus();
  ws.onopen = () => {
    live.ok = true; live.retry = 0; live.lastMsg = Date.now();
    ws.send(JSON.stringify({ op: 'subscribe', args: [live.topic] }));
    live.ping = setInterval(() => { try { ws.send('{"op":"ping"}'); } catch {} }, 20e3);
    liveStatus();
  };
  ws.onmessage = ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    live.lastMsg = Date.now();
    if (!m.topic || m.topic !== live.topic || !Array.isArray(m.data)) return;
    for (const d of m.data) liveCandle(d);
    liveStatus();
  };
  ws.onclose = () => {
    live.ok = false; clearInterval(live.ping); live.ws = null; liveStatus();
    if (!liveWanted()) return;
    live.retry = Math.min(live.retry + 1, 6);
    live.timer = setTimeout(liveSub, 1000 * 2 ** live.retry);
  };
  ws.onerror = () => {};
}
function liveCandle(d) {
  if (!A || A.key !== key(S.sel) + S.tf) return;
  const all = A.all, t = Math.floor(+d.start / 1000);
  const c = { t, o: +d.open, h: +d.high, l: +d.low, c: +d.close, v: +d.volume };
  const last = all[all.length - 1];
  if (t < last.t) return;
  let closed = false;
  if (t === last.t) Object.assign(last, c);
  else { all.push(c); closed = true; } // předchozí svíčka se zavřela
  candles.update({ time: t + TZ, open: c.o, high: c.h, low: c.l, close: c.c });
  vol.update({ time: t + TZ, value: c.v, color: volCol(c) });
  A.last = all[all.length - 1];
  $('livePx').textContent = fmt(c.c);
  $('livePx').className = 'livePx ' + (c.c >= c.o ? 'up' : 'dn');
  if (closed) {
    const keep = A.key;
    const sbKeep = A.sb; A = L.analyze(all); A.key = keep; A.sb = sbKeep;
    setData(A); renderCards(A);
  }
}
setInterval(liveStatus, 5e3);
document.addEventListener('visibilitychange', () => { if (document.hidden) liveClose(); else if (view === 'vChart') show(); });

let showId = 0;
async function show() {
  const id = ++showId, sel = S.sel;
  if (window._alSel !== key(sel)) { window._alSel = key(sel); $('alPrice').value = ''; }
  renderAlarmBox();
  $('sym').textContent = sel.sym; $('catBadge').textContent = CAT[sel.cat] + ' · ' + TF_NAME[S.tf] + ' · ' + HZ[hzOf(S.tf)];
  try {
    const k = await klines(sel.cat, sel.sym, S.tf);
    if (id !== showId) return;
    if (k.length < 60) { $('cards').innerHTML = '<p class="mute">Na tomto páru je málo svíček.</p>'; return; }
    const first = !A || A.key !== key(sel) + S.tf;
    let sbd = null;
    if (S.sb) { try { sbd = await sbData(sel.cat, sel.sym); } catch {} }
    if (id !== showId) return;
    A = L.analyze(k); A.key = key(sel) + S.tf; A.sb = sbd;
    setData(A); renderCards(A); renderAlarmBox();
    $('livePx').textContent = fmt(A.last.c); $('livePx').className = 'livePx ' + (A.last.c >= A.last.o ? 'up' : 'dn');
    if (first) {
      // nový pár / timeframe: zapnout znovu automatické měřítko ceny (po ručním posunu osy zůstávalo vypnuté)
      chart.priceScale('right').applyOptions({ autoScale: true }); rsiChart.priceScale('right').applyOptions({ autoScale: true });
      // zachovat poslední přiblížení (počet zobrazených svíček) i při přepnutí páru / timeframe
      const span = Math.max(20, Math.min(600, store.get('span', 95)));
      spanLock = true;
      const fit = () => chart.timeScale().setVisibleLogicalRange({ from: k.length - span + 5, to: k.length + 5 }); fit();
      setTimeout(() => { fit(); spanLock = false; }, 120);
    }
    liveSub();
  } catch (e) { if (id === showId) { netErr(e); $('cards').innerHTML = `<p class="dn">${esc(e.message || e)}</p>`; } }
}

// ---------------------------------------------------------------- vlastní alarmy na cenu
// Alarm se spustí jednou, když cena dosáhne úrovně. Na pozadí ho hlídá Android (5min svíčky od nastavení).
const ALARM_DIR = { above: 'Cena nad', below: 'Cena pod' };
// typ obchodu u alarmu: spot = nákup / prodej, perpy = long / short
const ACT = { buy: 'Nákup', sell: 'Prodej', long: 'Long', short: 'Short' };
const actsFor = cat => cat === 'spot' ? ['buy', 'sell'] : ['long', 'short'];
function actOf(a) {
  if (a.act !== undefined) return a.act;
  if (a.auto) return a.cat === 'spot' ? 'buy' : (a.side === 'short' ? 'short' : 'long');
  return '';
}
function defAct(cat, dir) { const [up, dn] = actsFor(cat); return dir === 'below' ? up : dn; }
function fillAct(sel, cat, val) {
  sel.innerHTML = actsFor(cat).map(v => `<option value="${v}">${ACT[v]}</option>`).join('') + '<option value="">Bez typu</option>';
  sel.value = val ?? actsFor(cat)[0];
}
const actTag = a => { const t = actOf(a); return t ? `<span class="sd ${t === 'buy' || t === 'long' ? 'sd-l' : 'sd-s'}">${ACT[t].toUpperCase()}</span> ` : ''; };
function alarmText(a) { return `${actTag(a)}${a.auto ? '<span class="hzt">auto</span> ' : ''}${a.auto && a.tf ? `<span class="hzt h-${hzOf(a.tf)}">${TF_NAME[a.tf]}</span> ` : ''}${ALARM_DIR[a.dir]} ${fmt(a.price)}${a.note ? ' · ' + esc(a.note) : ''}${a.auto && !a.done && a.expires ? ` <span class="mute small">(platí do ${dstr(a.expires / 1000, true)})</span>` : ''}`; }
function alarmItem(a, withSym) {
  return `<div class="it al" data-al="${esc(a.id)}"><span>${withSym ? `<b>${esc(a.sym)}</b> ` : ''}${alarmText(a)}
    <time>${a.done ? 'spuštěno ' + dstr(a.done / 1000, true) : 'nastaveno ' + dstr(a.created / 1000, true)}</time></span>
    <button class="x" data-del="${esc(a.id)}" aria-label="Smazat alarm">×</button></div>`;
}
function renderAlarmBox() {
  if (!$('alarmBox')) return;
  if ($('alAct').dataset.cat !== S.sel.cat) { fillAct($('alAct'), S.sel.cat); $('alAct').dataset.cat = S.sel.cat; }
  const mine = S.alarms.filter(a => a.cat === S.sel.cat && a.sym === S.sel.sym);
  $('alarmList').innerHTML = mine.length ? mine.map(a => alarmItem(a, false)).join('') : '<p class="small">Pro tento pár zatím žádný alarm.</p>';
  const last = A && A.key === key(S.sel) + S.tf ? A.last.c : null;
  if (last && !$('alPrice').value) $('alPrice').value = +last.toPrecision(6);
}
function syncAlarmsFromNative() {
  if (!N) return;
  try {
    const st = JSON.parse(N.getStatus()), done = st.alarmsDone || {};
    let ch = false;
    // automatické alarmy z pozadí (vstup FVG): přidat do seznamu, vypršelé nesplněné odebrat
    const seenA = new Set(store.get('autoSeen', []));
    for (const a of st.autoAlarms || []) {
      if (seenA.has(a.id)) continue;
      seenA.add(a.id);
      if (Date.now() < a.expires) { S.alarms.push(a); ch = true; }
    }
    store.set('autoSeen', [...seenA].slice(-300));
    const before = S.alarms.length;
    S.alarms = S.alarms.filter(a => !(a.auto && !a.done && !done[a.id] && a.expires && Date.now() > a.expires));
    if (S.alarms.length !== before) ch = true;
    for (const a of S.alarms) if (!a.done && done[a.id]) { a.done = done[a.id]; ch = true; }
    if (ch) saveWatch();
  } catch {}
}
function checkAlarmsBrowser() {
  if (N || S.alarmsOff) return;
  for (const a of S.alarms) {
    if (a.done) continue;
    const t = S.tickers[a.cat][a.sym]; if (!t) continue;
    const p = +t.lastPrice;
    if (a.dir === 'above' ? p >= a.price : p <= a.price) {
      a.done = Date.now();
      const text = `${actOf(a) ? ACT[actOf(a)].toUpperCase() + " " : ""}${a.sym}: ${ALARM_DIR[a.dir].toLowerCase()} ${fmt(a.price)} (teď ${fmt(p)})`;
      blog.unshift({ at: Date.now(), text, tested: true, cat: a.cat, sym: a.sym, tf: S.tf }); store.set('log', blog);
      try { if (Notification.permission === 'granted') new Notification('Alarm ' + a.sym, { body: text }); } catch {}
    }
  }
  saveWatch();
}
$('alAdd').addEventListener('click', () => {
  const price = parseFloat(String($('alPrice').value).replace(',', '.'));
  if (!(price > 0)) { showToast('Zadej cenu.'); return; }
  const last = A && A.key === key(S.sel) + S.tf ? A.last.c : null;
  let dir = $('alDir').value;
  if (dir === 'auto') dir = last && price < last ? 'below' : 'above';
  S.alarms.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), cat: S.sel.cat, sym: S.sel.sym, dir, price, act: $('alAct').value, note: $('alNote').value.trim().slice(0, 60), created: Date.now() });
  $('alNote').value = '';
  saveWatch(); renderAlarmBox(); showToast(`Alarm nastaven: ${ALARM_DIR[dir].toLowerCase()} ${fmt(price)}`);
});
document.addEventListener('click', e => {
  const d = e.target.closest('[data-del]');
  if (d) { S.alarms = S.alarms.filter(a => a.id !== d.dataset.del); saveWatch(); renderAlarmBox(); renderAlerts(); renderPairs(); return; }
  const it = e.target.closest('#allAlarms [data-al]');
  if (it) { const a = S.alarms.find(x => x.id === it.dataset.al); if (a) window.openPair(a.cat, a.sym); }
});

// ---------------------------------------------------------------- záloha nastavení
function backupText() { return JSON.stringify({ v: 1, watch: S.watch, alarms: S.alarms, scanTfs: S.scanTfs, shorts: S.shorts, sort: S.sort }); }
$('bBackup').addEventListener('click', async () => {
  const t = backupText();
  let ok = false;
  try { if (N && N.copyText) { N.copyText(t); ok = true; } else { await navigator.clipboard.writeText(t); ok = true; } } catch {}
  $('restoreTxt').value = t;
  showToast(ok ? 'Záloha zkopírovaná do schránky. Ulož si ji třeba do poznámek.' : 'Zkopíruj text zálohy z políčka níže.');
});
$('bRestore').addEventListener('click', () => {
  try {
    const d = JSON.parse($('restoreTxt').value);
    if (!Array.isArray(d.watch)) throw new Error();
    S.watch = d.watch.filter(w => w && w.cat && w.sym).map(w => ({ cat: String(w.cat), sym: String(w.sym), alerts: w.alerts !== false }));
    S.alarms = Array.isArray(d.alarms) ? d.alarms.filter(a => a && a.id && a.sym && a.price > 0) : [];
    if (Array.isArray(d.scanTfs)) { S.scanTfs = d.scanTfs; store.set('scanTfs', S.scanTfs); }
    if (typeof d.shorts === 'boolean') { S.shorts = d.shorts; store.set('shorts', S.shorts); }
    if (d.sort) { S.sort = d.sort; store.set('sort', S.sort); $('sortSel').value = S.sort; }
    saveWatch(); renderPairs(); renderAlerts(); refreshPrices(); showToast(`Obnoveno: ${S.watch.length} párů, ${S.alarms.length} alarmů.`);
  } catch { showToast('Tohle nevypadá jako záloha ze Signálů.'); }
});

// ---------------------------------------------------------------- souhrn pro seznam (stav signálů)
let summarizing = false;
async function summarize() {
  if (summarizing) return; summarizing = true;
  try {
    for (const w of S.watch.slice()) {
      try {
        const a = L.analyze(await klines(w.cat, w.sym, 'D'));
        const sh = w.cat !== 'spot';
        const st = r => r.open ? 'open' : r.pending ? 'pending' : null;
        let sbs = null;
        if (S.sb) { try { const d = await sbData(w.cat, w.sym); sbs = d.r.open ? 'open' : d.r.active ? 'sweep' : null; } catch {} }
        S.summary[key(w)] = { donL: a.don.long, donS: sh && a.don.short, fvgL: st(a.fvgLong), fvgS: sh ? st(a.fvgShort) : null, sb: sbs };
        if (!N) browserAlerts(w, 'D', a);
        renderPairs();
      } catch {}
    }
    if (!N) for (const tf of S.scanTfs.filter(t => t !== 'D')) for (const w of S.watch) { try { browserAlerts(w, tf, L.analyze(await klines(w.cat, w.sym, tf))); } catch {} }
    store.set('summary', S.summary);
    flushBrowserSummary();
    checkAlarmsBrowser();
  } finally { summarizing = false; }
}

// ---------------------------------------------------------------- upozornění
// V Androidu hlídá signály aplikace na pozadí (Java). V prohlížeči jen otevřená stránka.
const seen = store.get('seen', {});
let blog = store.get('log', []);
function spotAlert(t) { return t.replace('KOUPIT spot', 'KOUPIT').replace('PRODAT spot', 'PRODAT').replace('LONG vstup: limit na FVG vyplněn', 'KOUPENO: limitní nákup na FVG vyplněn').replace('FVG long uzavřen', 'PRODAT: FVG obchod uzavřen').replace('limit buy', 'limitní nákup'); }
const browserNew = new Set();
function flushBrowserSummary() {
  if (!browserNew.size) return;
  try { if (Notification.permission === 'granted') new Notification('Nové signály: ' + browserNew.size, { body: [...browserNew].join(', '), tag: 'signaly-summary' }); } catch {}
  browserNew.clear();
}
function browserAlerts(w, tf, a) {
  if (!S.scanTfs.includes(tf) || (w.cat === 'spot' && hzOf(tf) === 's')) return; // zvoneček jen ztlumí upozornění, signály se ukládají vždy
  for (const al of a.alerts) {
    if (al.id.includes('short') && (w.cat === 'spot' || !S.shorts)) continue;
    const k0 = `${key(w)}|${tf}|${al.id}|${al.t}`;
    if (seen[k0]) continue;
    seen[k0] = Date.now(); store.set('seen', seen);
    const text = `${w.sym} ${TF_NAME[tf]}: ${w.cat === 'spot' ? spotAlert(al.title) : al.title}`;
    blog.unshift({ at: Date.now(), text, tested: al.tested, cat: w.cat, sym: w.sym, tf, h: hzOf(tf), id: al.id, t: al.t, muted: !w.alerts }); blog = blog.slice(0, 100); store.set('log', blog);
    if (w.alerts) browserNew.add(w.sym);
  }
}
// ---------------------------------------------------------------- platnost signálů v historii
// Signál platí, dokud trvá: pozice Donchian otevřená, FVG limit čeká nebo obchod běží, SB obchod běží.
// Výstupy platí jen do zavření další svíčky. Ze stejné strategie na páru a rámci platí nejvýš ten nejnovější.
function sigId(l) {
  if (l.id) return l.id;
  const t = l.text || '';
  if (l.h === 'a' || / cena (nad|pod) /.test(t)) return 'alarm';
  if (/po sweepu/.test(t)) return 'sb-long-entry';
  if (/Nová býčí FVG/.test(t)) return 'fvg-long-setup';
  if (/Nová medvědí FVG/.test(t)) return 'fvg-short-setup';
  if (/FVG long uzavřen|FVG obchod uzavřen/.test(t)) return 'fvg-long-exit';
  if (/FVG short uzavřen/.test(t)) return 'fvg-short-exit';
  if (/KOUPENO|LONG vstup/.test(t)) return 'fvg-long-fill';
  if (/SHORT vstup/.test(t)) return 'fvg-short-fill';
  if (/Zavřít SHORT/.test(t)) return 'don-short-exit';
  if (/PRODAT/.test(t)) return 'don-long-exit';
  if (/SHORT:/.test(t)) return 'don-short-entry';
  if (/KOUPIT/.test(t)) return 'don-long-entry';
  return 'other';
}
function sigValid(id, t, a, sbd) {
  const [s, side, kind] = id.split('-'), lastT = a.k[a.k.length - 1].t;
  if (s === 'sb') { const o = sbd && sbd.r.open; return !!o && (t == null || o.et === t); }
  if (kind === 'exit') return t != null && t === lastT;
  if (s === 'don') {
    if (!(side === 'long' ? a.don.long : a.don.short)) return false;
    const e = [...a.don.events].reverse().find(x => x.side === side && x.kind === 'entry');
    return t == null || (!!e && a.k[e.i].t === t);
  }
  if (s === 'fvg') {
    const r = side === 'long' ? a.fvgLong : a.fvgShort, cur = r.open || r.pending;
    if (!cur) return false;
    if (t == null) return true;
    return kind === 'setup' ? a.k[cur.setupI].t === t : !!r.open && a.k[r.open.ei].t === t;
  }
  return false;
}
const lkey = l => l.at + '|' + l.text;
let logValid = new Map(), logMkt = new Map(), logValidAt = 0, validating = false;
function mktFor(id, a, sbd, cat) {
  const [s, side, kind] = id.split('-'), px = a.last.c;
  if (kind === 'exit') return null;
  if (s === 'sb') { const o = sbd && sbd.r.open; return o ? mktEval('long', o.epx, o.stop, o.target, px, cat) : null; }
  if (s === 'don') {
    const e = [...a.don.events].reverse().find(x => x.side === side && x.kind === 'entry'); if (!e) return null;
    const k20 = a.k.slice(-20), stop = side === 'long' ? Math.min(...k20.map(x => x.l)) : Math.max(...k20.map(x => x.h));
    return mktEval(side, e.price, stop, null, px, cat);
  }
  if (s === 'fvg') { const r = side === 'long' ? a.fvgLong : a.fvgShort, c = r.open || r.pending; if (!c) return null; return mktEval(side, c.epx ?? c.entry, c.stop, c.target, px, cat); }
  return null;
}
async function validateLog(log) {
  if (validating) return; validating = true;
  try {
    const newest = new Map(), res = new Map(), mkt = new Map();
    for (const l of log) {
      const id = sigId(l); if (id === 'alarm' || id === 'other') continue;
      const g = `${l.cat}|${l.sym}|${l.tf}|${id.split('-').slice(0, 2).join('-')}`;
      if (newest.has(g)) { res.set(lkey(l), false); continue; } // starší signál téže strategie už neplatí
      newest.set(g, l);
    }
    const byChart = new Map();
    for (const l of newest.values()) { const ck = `${l.cat}|${l.sym}|${l.tf}`; if (!byChart.has(ck)) byChart.set(ck, []); byChart.get(ck).push(l); }
    for (const [ck, ls] of byChart) {
      const [cat, sym, tf] = ck.split('|');
      try {
        const a = L.analyze(await klines(cat, sym, tf));
        let sbd = null;
        if (ls.some(l => sigId(l).startsWith('sb'))) { try { sbd = await sbData(cat, sym); } catch {} }
        for (const l of ls) {
          const ok = sigValid(sigId(l), l.t ?? null, a, sbd); res.set(lkey(l), ok);
          if (ok) { const e = mktFor(sigId(l), a, sbd, cat); if (e) mkt.set(lkey(l), e); }
        }
      } catch { for (const l of ls) res.set(lkey(l), null); }
    }
    logValid = res; logMkt = mkt; logValidAt = Date.now();
  } finally { validating = false; }
  if (view === 'vAlerts' || view === 'vSignals' || view === 'vAlarms') renderAlerts();
}
let onlyMkt = store.get('onlyMkt', false), onlyValid = store.get('onlyValid', true), logS = store.get('logS', 'all'), logP = store.get('logP', 'all');
function renderAlerts() {
  document.querySelectorAll('.scanTf').forEach(c => c.checked = S.scanTfs.includes(c.value));
  $('cShorts').checked = S.shorts; $('cSb').checked = S.sb; $('cAutoAl').checked = S.autoAlarm;
  let log = blog, info = 'V prohlížeči se kontroluje jen při otevřené stránce.';
  if (N) {
    try { log = JSON.parse(N.getLog()); } catch { log = []; }
    try {
      const st = JSON.parse(N.getStatus());
      info = `Aplikace kontroluje signály na pozadí zhruba každých 15 minut, i když je zavřená. Android to může při úspoře baterie zdržet. ${st.lastScan ? 'Poslední kontrola: ' + dstr(st.lastScan / 1000, true) + (st.lastError ? ` (chyba: ${esc(st.lastError)})` : '') + '.' : 'Zatím neproběhla žádná kontrola.'}`;
      $('bNotif').textContent = st.notif ? 'Upozornění jsou povolená' : 'Povolit upozornění';
      $('bNotif').classList.toggle('pri', !st.notif);
    } catch {}
  } else {
    const g = 'Notification' in window && Notification.permission === 'granted';
    $('bNotif').textContent = g ? 'Upozornění jsou povolená' : 'Povolit upozornění';
  }
  $('scanInfo').innerHTML = info;
  syncAlarmsFromNative();
  const act = S.alarms.filter(a => !a.done), done = S.alarms.filter(a => a.done);
  $('allAlarms').innerHTML = S.alarms.length ? [...act, ...done].map(a => alarmItem(a, true)).join('') : '<p class="small">Žádné alarmy. Nastavíš je v detailu páru pod grafem.</p>';
  const isAlarm = l => l.h === 'a' || / cena (nad|pod) /.test(l.text);
  for (const l of log) if (!l.h) l.h = isAlarm(l) ? 'a' : hzOf(l.tf);
  if (Date.now() - logValidAt > 120e3 && !validating) validateLog(log);
  const isOk = l => l.h !== 'a' && logValid.get(lkey(l)) === true;
  const sideOf = l => { const id = sigId(l); return id.includes('-short-') ? 'short' : id.includes('-long-') ? 'long' : ''; };
  log = log.filter(l => !(l.cat === 'spot' && l.h === 's')); // spot: bez krátkodobých (scalp) signálů
  const baseV = (onlyValid || onlyMkt ? log.filter(isOk) : log).filter(l => !onlyMkt || (logMkt.get(lkey(l)) || {}).cls === 'up');
  // výběr páru: páry ze seznamu + páry, které mají nějaký signál v historii
  const pk = l => l.cat + '|' + l.sym;
  const pairs = [...new Set([...S.watch.map(key), ...log.filter(l => l.h !== 'a').map(pk)])];
  if (logP !== 'all' && !pairs.includes(logP)) logP = 'all';
  const cntP = k => baseV.filter(l => pk(l) === k).length;
  $('logP').innerHTML = `<option value="all">Všechny páry (${baseV.length})</option>` + pairs.map(k => { const [c, sy] = k.split('|'); return `<option value="${esc(k)}">${esc(sy)}${c === 'spot' ? ' spot' : ''} (${cntP(k)})</option>`; }).join('');
  $('logP').value = logP;
  const base0 = logP === 'all' ? baseV : baseV.filter(l => pk(l) === logP);
  const cntS = sd => base0.filter(l => sd === 'all' || sideOf(l) === sd).length;
  $('logS').innerHTML = [['all', 'Long i short'], ['long', 'Jen long'], ['short', 'Jen short']].map(([v, n]) => `<button data-sd="${v}" class="${logS === v ? 'on' : ''}">${n} ${cntS(v)}</button>`).join('');
  const base = logS === 'all' ? base0 : base0.filter(l => sideOf(l) === logS);
  const cnt = h => base.filter(l => h === 'all' || l.h === h).length;
  $('logF').innerHTML = [['all', 'Vše'], ['s', 'Scalp'], ['m', 'Mid term'], ['l', 'Long term'], ['a', 'Alarmy']].map(([h, n]) => `<button data-h="${h}" class="${logF === h ? 'on' : ''}">${n} ${cnt(h)}</button>`).join('');
  $('cValid').checked = onlyValid; $('cMkt').checked = onlyMkt;
  const shown = base.filter(l => logF === 'all' || l.h === logF);
  const vb = l => { if (l.h === 'a') return ''; const v = logValid.get(lkey(l)); return v === true ? '<span class="badge bt">platí</span>' : v === false ? '<span class="badge vis">už neplatí</span>' : ''; };
  const empty = onlyMkt && logValidAt ? 'Teď žádný platný signál nemá dobrý vstup za market cenu. Počkej na limit nebo vypni tento filtr.' : onlyValid ? (logValidAt ? (logS !== 'all' ? `Teď neplatí žádný ${logS} signál.` : 'Teď neplatí žádný signál.') + ' Starší najdeš po vypnutí „Jen platné“.' : 'Ověřuji, které signály ještě platí…') : 'Zatím žádné signály.';
  const side = l => { const id = sigId(l); return id.includes('-short-') ? 'short' : id.includes('-long-') ? 'long' : ''; };
  const sideTag = l => { const sd = side(l); if (!sd) return ''; if (sd === 'long') { const ex = sigId(l).endsWith('-exit'); return `<span class="sd sd-l">${l.cat === 'spot' ? (ex ? 'PRODAT' : 'KOUPIT') : (ex ? 'ZAVŘÍT LONG' : 'LONG')}</span>`; } return `<span class="sd sd-s">${sigId(l).endsWith('-exit') ? 'ZAVŘÍT SHORT' : 'SHORT'}</span>`; };
  $('log').innerHTML = shown.length ? shown.map(l => `<div class="it${l.h === 'a' ? ' al-it' : ''}${side(l) ? ' it-' + side(l) : ''}${!onlyValid && logValid.get(lkey(l)) === false ? ' old' : ''}" data-o="${esc(l.cat + '|' + l.sym + '|' + l.tf)}"><time>${dstr(l.at / 1000, true)} ${l.h === 'a' ? '<span class="hzt">Alarm</span>' : hzTag(l.h)} ${l.cat === 'spot' ? '<span class="sd sd-spot">SPOT</span> ' : ''}${sideTag(l)}</time>${esc(l.text)}${logMkt.get(lkey(l)) ? `<span class="mkt ${logMkt.get(lkey(l)).cls}">${logMkt.get(lkey(l)).txt}</span>` : ''} ${vb(l)} ${l.muted ? '<span class="badge vis">ztlumeno</span>' : ''} ${l.tested ? '' : '<span class="badge nt">netestováno</span>'}</div>`).join('') : `<p class="mute">${empty}</p>`;
}

$('cMkt').addEventListener('change', () => { onlyMkt = $('cMkt').checked; store.set('onlyMkt', onlyMkt); renderAlerts(); });
$('cValid').addEventListener('change', () => { onlyValid = $('cValid').checked; store.set('onlyValid', onlyValid); renderAlerts(); });
$('logP').addEventListener('change', () => { logP = $('logP').value; store.set('logP', logP); renderAlerts(); });
$('logS').addEventListener('click', e => { const b = e.target.closest('[data-sd]'); if (b) { logS = b.dataset.sd; store.set('logS', logS); renderAlerts(); } });
$('logF').addEventListener('click', e => { const b = e.target.closest('[data-h]'); if (b) { logF = b.dataset.h; store.set('logF', logF); renderAlerts(); } });
$('log').addEventListener('click', e => { const it = e.target.closest('[data-o]'); if (it) { const [c, s, t] = it.dataset.o.split('|'); window.openPair(c, s, it.classList.contains('al-it') ? null : t); } });
document.querySelectorAll('.scanTf').forEach(c => c.addEventListener('change', () => { S.scanTfs = [...document.querySelectorAll('.scanTf:checked')].map(x => x.value); store.set('scanTfs', S.scanTfs); saveWatch(); }));
$('cAutoAl').addEventListener('change', () => { S.autoAlarm = $('cAutoAl').checked; store.set('autoAlarm', S.autoAlarm); saveWatch(); });
$('cSb').addEventListener('change', () => { S.sb = $('cSb').checked; store.set('sb', S.sb); saveWatch(); });
$('cShorts').addEventListener('change', () => { S.shorts = $('cShorts').checked; store.set('shorts', S.shorts); saveWatch(); });
$('bNotif').addEventListener('click', async () => {
  if (N) { N.requestNotif(); setTimeout(renderAlerts, 1500); return; }
  if ('Notification' in window) { await Notification.requestPermission().catch(() => {}); renderAlerts(); }
});
$('bScan').addEventListener('click', () => {
  $('bScan').textContent = 'Kontroluji…';
  if (N) N.scanNow(); else summarize().then(window.onScanDone);
});
window.onScanDone = () => { $('bScan').textContent = 'Skenovat teď'; renderAlerts(); renderPairs(); };
document.addEventListener('visibilitychange', () => { if (!document.hidden) { syncAlarmsFromNative(); renderPairs(); } });

// ---------------------------------------------------------------- aktualizace z GitHubu
let upd = null;
window.onUpdate = r => {
  upd = r;
  const cur = r.currentName || (N && N.version()) || '?';
  if (r.error === 'private') { $('updInfo').textContent = `Verze ${cur}. Aktualizace nejdou zkontrolovat: repozitář na GitHubu je soukromý.`; }
  else if (r.error) { $('updInfo').textContent = `Verze ${cur}. Kontrola se nepovedla (${r.error}).`; }
  else if (r.latest > r.current && r.url) {
    $('updInfo').textContent = `Verze ${cur}. K dispozici je ${r.latestName}.`;
    $('bUpd').textContent = 'Aktualizovat na ' + r.latestName; $('bUpd').classList.add('pri');
    $('updText').textContent = 'Nová verze ' + r.latestName; $('updBanner').classList.add('show');
  } else { $('updInfo').textContent = `Verze ${cur}, nejnovější.`; $('bUpd').textContent = 'Zkontrolovat aktualizaci'; $('bUpd').classList.remove('pri'); $('updBanner').classList.remove('show'); }
};
function doUpdate() {
  if (upd && upd.latest > upd.current && upd.url) { N.installUpdate(upd.url, upd.latestName); showToast('Stahuji… po stažení potvrď instalaci.'); $('updBanner').classList.remove('show'); }
  else { $('updInfo').textContent = 'Kontroluji…'; N.checkUpdate(); }
}
if (N && N.checkUpdate) {
  $('bUpd').addEventListener('click', doUpdate);
  $('bUpdNow').addEventListener('click', doUpdate);
  $('updInfo').textContent = 'Verze ' + N.version();
  $('verTag').textContent = 'v' + N.version();
  N.checkUpdate();
} else { $('updInfo').textContent = 'Aktualizace se kontrolují jen v Android aplikaci.'; $('bUpd').style.display = 'none'; }

// ---------------------------------------------------------------- start
syncButtons(); renderPairs(); saveWatch();
refreshPrices().then(summarize);
setInterval(() => { if (!document.hidden) { refreshPrices(); if (view === 'vChart' && !live.ok) show(); } }, 60e3);
setInterval(() => { if (!document.hidden) summarize(); }, 5 * 60e3);
// ---------------------------------------------------------------- nastavení vzhledu
function syncTheme() {
  $('colUp').value = TH.up; $('colDn').value = TH.dn; $('colWickUp').value = TH.wu; $('colWickDn').value = TH.wd; $('colBg').value = TH.bg;
  $('cHollow').checked = TH.hollow; $('cGrid').checked = TH.grid; $('cVol').checked = TH.vol;
  $('themePre').innerHTML = Object.keys(THEMES).map(n => `<button data-th="${esc(n)}">${esc(n)}</button>`).join('');
}
function setTheme(t) { TH = { ...TH, ...t }; store.set('theme', TH); applyTheme(); syncTheme(); }
$('themePre').addEventListener('click', e => { const b = e.target.closest('[data-th]'); if (b) { setTheme(THEMES[b.dataset.th]); showToast('Vzhled: ' + b.dataset.th); } });
[['colUp', 'up'], ['colDn', 'dn'], ['colWickUp', 'wu'], ['colWickDn', 'wd'], ['colBg', 'bg']].forEach(([id, k]) => $(id).addEventListener('input', () => setTheme({ [k]: $(id).value })));
[['cHollow', 'hollow'], ['cGrid', 'grid'], ['cVol', 'vol']].forEach(([id, k]) => $(id).addEventListener('change', () => setTheme({ [k]: $(id).checked })));
syncTheme(); applyTheme();

// ---------------------------------------------------------------- záložka Alarmy
function renderAlarmTab() {
  $('bAlOff').textContent = S.alarmsOff ? 'Zapnout všechny' : 'Vypnout všechny';
  $('bAlOff').classList.toggle('pri', S.alarmsOff);
  $('alOffInfo').style.display = S.alarmsOff ? '' : 'none';
  $('allAlarms').classList.toggle('old', S.alarmsOff);
}
$('bAlOff').addEventListener('click', () => {
  S.alarmsOff = !S.alarmsOff; store.set('alarmsOff', S.alarmsOff); saveWatch(); renderAlarmTab();
  showToast(S.alarmsOff ? 'Všechny alarmy vypnuté' : 'Alarmy zase hlídají');
});
let delArm = null;
function armDel(btn, label, doIt) {
  if (delArm === btn) { clearTimeout(btn._t); delArm = null; btn.textContent = label; btn.classList.remove('pri'); doIt(); return; }
  delArm = btn; btn.textContent = 'Opravdu? Klepni znovu'; btn.classList.add('pri');
  btn._t = setTimeout(() => { delArm = null; btn.textContent = label; btn.classList.remove('pri'); }, 3000);
}
$('bAlDelAll').addEventListener('click', () => armDel($('bAlDelAll'), 'Smazat všechny', () => {
  const n = S.alarms.length; S.alarms = []; saveWatch(); renderAlerts(); renderAlarmBox(); renderPairs(); showToast(`Smazáno ${n} alarmů`);
}));
$('bAlDelDone').addEventListener('click', () => {
  const n = S.alarms.filter(a => a.done).length; S.alarms = S.alarms.filter(a => !a.done); saveWatch(); renderAlerts(); renderPairs(); showToast(n ? `Smazáno ${n} spuštěných alarmů` : 'Žádné spuštěné alarmy');
});
renderAlarmTab();
}
