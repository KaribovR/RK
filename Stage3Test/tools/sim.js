'use strict';
// ============================================================================
// Stage3Test/tools/sim.js — СИМУЛЯТОР СТЕНДА (ТЕСТ): живой плеер «Этап 1 + Этап 2».
//
//   node tools/sim.js <МОНЕТА> [--months N]
//
// Прогоняет монету свеча за свечой (core/map1.js + core/mind2.js) и собирает один HTML-файл:
// runs/<дата>_sim/sim_<МОНЕТА>.html — открыть двойным кликом, интернет не нужен.
//
// За основу — плеер тренажёра (Trainer/replay.js + ui/replay_template.html): тот же формат данных
// и те же кнопки. Добавлено (договор Docs/RK_STAGE12_CONTRACT_НЕ_ДЕЙСТВУЕТ.md §5):
//   • на графике — каналы 4H/1H «на сейчас» с трендовой (↑ → ↓) и пробоями; «твёрдые» зоны;
//   • по галочке (выкл.) — числовые зоны Этапа 2;
//   • по кнопке «Этап 2» — панель «в уме»: знак EMA, лампа, импульс, развилка, индикаторы.
// Тренажёр не меняется.
// ============================================================================

const fs = require('fs');
const path = require('path');
const { runCoin, trainer, cfg } = require('../core/map1');
const { Mind2, mindRecord } = require('../core/mind2');
const G = trainer('core/geometry');
const REP = trainer('core/report');

const args = process.argv.slice(2);
let months = 0;
const mi = args.indexOf('--months');
if (mi >= 0) { months = Math.max(1, parseInt(args[mi + 1], 10) || 1); args.splice(mi, 2); }
const sym = (args.filter(a => !a.startsWith('--'))[0] || '').toUpperCase();
if (!sym) { console.log('Запуск: node tools/sim.js <МОНЕТА> [--months N]'); process.exit(1); }

const iso = x => new Date(x).toISOString().slice(0, 16).replace('T', ' ');
let BASE_T = 0;
const tm = t => Math.round((t - BASE_T) / 60000);
const r6 = x => (x == null || !isFinite(x)) ? null : +x.toPrecision(6);
const r3 = x => (x == null || !isFinite(x)) ? null : +x.toFixed(3);

// ---------- скопировано из Trainer/replay.js без изменений (формат плеера) ----------
const KEY_EVERY = 48;
const STATUS = { 'жив': 0, 'стареет': 1, 'мёртв': 2 };
function snap(t, m) {
  if (!m.ready) return { t: tm(t), ready: 0, reason: m.reason };
  const floors = (m.tf === '15m' || m.tf === '1h') ? m.floors.filter(x => x.status !== 'мёртв') : m.floors;
  return {
    t: tm(t), ready: 1, tol: +m.tol.toFixed(5),
    n: m.nodes.map(x => [tm(x.t), r6(x.p), x.kind, x.edge ? 1 : 0]),
    f: floors.map(x => [r6(x.lvl), r6(x.lo), r6(x.hi), x.visits, x.reacts, x.epochs, STATUS[x.status], x.roleChanged ? 1 : 0,
      tm(x.firstT), tm(x.lastT),
      (x.insideOf || []).map(p => `${p.tf}:${r6(p.lvl)}`).join('|'),
      Object.keys(x.childFloors || {}).map(k => `${k}:${x.childFloors[k]}/${x.childNodes[k]}`).join('|')]),
    g: m.tf === '15m' ? [] : m.legs.filter(l => l.big).map(l => [tm(l.t0), r6(l.p0), tm(l.t1), r6(l.p1)]),
  };
}
function listDiff(prev, next, keyOf) {
  const pk = new Map(prev.map(x => [keyOf(x), JSON.stringify(x)]));
  const nk = new Set(next.map(keyOf));
  const r = []; for (const k of pk.keys()) if (!nk.has(k)) r.push(k);
  const a = [];
  for (const x of next) { const k = keyOf(x); const old = pk.get(k); if (old === undefined) a.push(x); else if (old !== JSON.stringify(x)) { r.push(k); a.push(x); } }
  return { r, a };
}
function encodeSnaps(list) {
  const out = []; let prev = null;
  list.forEach((s, i) => {
    if (!s.ready || !prev || !prev.ready || i % KEY_EVERY === 0) { out.push({ ...s, K: 1 }); }
    else out.push({ t: s.t, ready: 1, tol: s.tol,
      n: listDiff(prev.n, s.n, x => x[0] + ':' + x[2] + ':' + x[3]),
      f: listDiff(prev.f, s.f, x => String(x[0])),
      g: listDiff(prev.g, s.g, x => x[0] + ':' + x[2]) });
    prev = s;
  });
  return out;
}
function candlesOf(se, fromT) {
  const out = { t: [], o: [], h: [], l: [], c: [], m: [] };
  for (let i = 0; i < se.length; i++) {
    if (se.t[i] < fromT) continue;
    out.t.push(tm(se.t[i])); out.o.push(r6(se.o[i])); out.h.push(r6(se.h[i]));
    out.l.push(r6(se.l[i])); out.c.push(r6(se.c[i])); out.m.push(r6(se.mid[i]));
  }
  return out;
}
// ---------- конец копии ----------

// Канал «на сейчас» для плеера: [t, вид 0 нет/1 канал/2 предп., главная L/H, начало, верх/низ в начале,
//   верх/низ сейчас, наклон за свечу (лог), пробой прошлого: 1 вверх/-1 вниз/0, трендовая 1/0/-1/null]
const TRN = { 'вверх': 1, 'горизонтально': 0, 'вниз': -1 };
function chanRow(c, trend, tfMs) {
  const kind = c.found === 'канал' ? 1 : c.found === 'предполагаемый' ? 2 : 0;
  const br = c.broke ? (c.broke.dir === 'вверх' ? 1 : -1) : 0;
  if (!kind) return [tm(c.t), 0, '', 0, 0, 0, 0, 0, 0, br, null];
  const n = Math.round((c.t - c.startT) / tfMs), L = c.line, iS = L.i0 - n;
  return [tm(c.t), kind, c.G, tm(c.startT), r6(Math.exp(L.k * iS + L.top)), r6(Math.exp(L.k * iS + L.bot)),
    r6(c.top), r6(c.bot), +L.k.toPrecision(5), br, trend == null ? null : TRN[trend]];
}

function main() {
  const tplPath = path.join(__dirname, '..', 'ui', 'sim_template.html');
  let tpl;
  try { tpl = fs.readFileSync(tplPath, 'utf8'); }
  catch (e) { throw new Error(`[Sim] Failed to read template ${tplPath}: ${e.message}`); }

  const t0 = Date.now();
  const M = new Mind2(sym);
  const snaps = {}, lastKey = {};
  const CH = { '4h': [], '1h': [] }, chSeen = { '4h': -1, '1h': -1 };
  const S2 = [], NZ = [], FIRM = [];
  let lastNZ = '', lastFirm = '';

  const res = runCoin(sym, {
    months,
    onClose: (closed, clock) => M.onClose(closed, clock),
    onTestStart: (maps, histEnd) => {
      BASE_T = histEnd;
      for (const tf of G.GEO_TFS) { const s = snap(histEnd, maps[tf]); snaps[tf] = [s]; lastKey[tf] = JSON.stringify([s.n, s.f]); }
    },
    onMaps: (closed, maps, now, warm) => {
      if (warm) return;
      for (const tf of closed) {
        const s = snap(now, maps[tf]);
        const key = JSON.stringify([s.n, s.f]);
        if (key !== lastKey[tf]) { snaps[tf].push(s); lastKey[tf] = key; }
      }
    },
    onRecord: rec => {
      const m = mindRecord(M, rec);
      // каналы: одна строка на свечу своего ТФ
      for (const [tf, ms, tr] of [['4h', 4 * 3600000, m.trend.for1h4h], ['1h', 3600000, m.trend.for5m15m]]) {
        const c = rec.channels[tf];
        if (c && c.t !== chSeen[tf]) { chSeen[tf] = c.t; CH[tf].push(chanRow(c, tr, ms)); }
      }
      // числовые зоны и «твёрдые» — только при изменении
      const nz = JSON.stringify(m.numericZones.map(z => [r6(z.lo), r6(z.hi), z.touches]));
      if (nz !== lastNZ) { NZ.push([tm(rec.t), JSON.parse(nz)]); lastNZ = nz; }
      const fz = JSON.stringify(m.firmZones.map(z => `${z.tf}:${r6(z.lvl)}`).sort());
      if (fz !== lastFirm) { FIRM.push([tm(rec.t), JSON.parse(fz)]); lastFirm = fz; }
      // панель Этапа 2 — каждый час
      const I = m.ind, imp = m.impulse;
      S2.push({
        t: tm(rec.t), p: r6(rec.price), sg: m.emaSign, t4: m.trend.for1h4h, t1: m.trend.for5m15m, lamp: m.trend.lamp ? 1 : 0,
        inz: m.inNumericZone ? 1 : 0, fz: m.firmZones.length,
        imp: imp ? { d: imp.dir, A: [tm(imp.A.t), r6(imp.A.p)], E: [tm(imp.E.t), r6(imp.E.p)], K: imp.K ? [tm(imp.K.t), r6(imp.K.p)] : null,
          ps: r3(imp.pathShare), fk: imp.fork ? 1 : 0, firm: m.firmImpulse ? 1 : 0 } : null,
        fork: m.forkNow ? 1 : 0, e50: r6(m.ema50h),
        i: Object.fromEntries(['1h', '4h', '1d'].map(tf => [tf, { h: r6(I[tf].hist), r: r3(I[tf].rsi), k: r3(I[tf].k), d: r3(I[tf].d),
          a: r3(I[tf].adx), pd: r3(I[tf].pdi), nd: r3(I[tf].ndi), atr: r6(I[tf].atr) }])),
      });
    },
  });

  const fc = res.fc, clock = res.clock, histEnd = res.testFrom;
  const candles = {};
  for (const tf of cfg.TFS) {
    if (tf.name === '5m') continue;
    const from = tf.name === '15m' ? histEnd - 30 * 86400000 : 0;
    candles[tf.name] = candlesOf(clock.series(sym, tf.name), from);
  }
  // ---------- как в Trainer/replay.js ----------
  const DATA = {
    coin: sym, logic: cfg.LOGIC_VERSION + ' + стенд (ТЕСТ)', created: iso(Date.now()),
    base: histEnd, historyEnd: histEnd, end: clock.now, tfs: G.GEO_TFS,
    tfMs: Object.fromEntries(cfg.TFS.map(x => [x.name, x.ms])),
    candles, snaps: Object.fromEntries(Object.entries(snaps).map(([tf, l]) => [tf, encodeSnaps(l)])),
    sources: cfg.FORECAST.SOURCES, drawFrom: cfg.FORECAST.DRAW_FROM, brightFrom: cfg.FORECAST.BRIGHT_FROM,
    forecasts: fc.all.map(f => ({
      id: f.id, tf: f.tf, dir: f.dir, t: tm(f.createdT), price: r6(f.price), start: [tm(f.start.t), r6(f.start.p)],
      target: r6(f.target.p), edge: r6(f.target.edge), conf: +f.conf.toFixed(3), src: f.target.src, level: f.level,
      path: f.path.map(x => r6(x.p)), behind: r6(f.behind.invalid), behindLvl: r6(f.behind.lvl), mt: +f.mt.toFixed(5),
      rel: f.rel, few: f.few ? 1 : 0, zone: [r6(f.broken.lo), r6(f.broken.hi)],
      out: f.outcome ? { type: f.outcome.type, t: tm(f.outcome.t) } : null,
      head: REP.headLine(f), text: [...REP.thinking(f), ...REP.outcomeLines(f)],
    })),
    figures: fc.figs.map(g => ({ id: g.id, tf: g.tf, kind: g.kind, dir: g.dir, pts: g.pts.map(p => [tm(p.t), r6(p.p)]),
      neck: r6(g.neck), target: r6(g.target), tb: tm(g.tBreak), lenPct: +g.lenPct.toFixed(1), zones: g.zonesAtTarget,
      text: REP.figureLines(g) })),
    summary: REP.summary(fc.all, fc.refusals, fc.figs),
    orient: Object.fromEntries(Object.entries(fc.orientLog).map(([tf, l]) => [tf, l.map(x => [tm(x.t), x.dir])])),
    // ---------- стенд ----------
    ch: CH, nz: NZ, firm: FIRM, s2: S2,
  };
  DATA.reportMd = REP.markdown({ coin: sym, historyEnd: iso(histEnd), end: iso(clock.now) }, fc);

  const dir = path.join(__dirname, '..', 'runs', new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-') + '_sim');
  const out = path.join(dir, `sim_${sym}.html`);
  const html = tpl.replace('/*__DATA__*/null', JSON.stringify(DATA));
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(out, html); }
  catch (e) { throw new Error(`[Sim] Failed to write ${out}: ${e.message}`); }
  console.log(`[Sim] ${sym}: ${iso(histEnd)} → ${iso(clock.now)}, точек прогноза ${fc.all.length}, каналов 4H ${CH['4h'].length} / 1H ${CH['1h'].length} свечей, часов Этапа 2 ${S2.length}, ${((Date.now() - t0) / 1000).toFixed(0)} с, файл ${(Buffer.byteLength(html) / 1048576).toFixed(1)} МБ`);
  console.log(`      Открой двойным кликом: ${out}`);
}

try { main(); } catch (e) { console.error(e.message); process.exit(1); }
