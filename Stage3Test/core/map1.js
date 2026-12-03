'use strict';
// ============================================================================
// Stage3Test/core/map1.js — ОДНА КАРТА ЭТАПА 1 (ТЕСТ).
// Договор: Docs/RK_STAGE12_CONTRACT_НЕ_ДЕЙСТВУЕТ.md §1, §4, §5.
//
// Что делает: прогоняет монету вперёд по архиву ТЕМ ЖЕ циклом, что Trainer/replay.js
// (часы → сторож → карты закрывшихся ТФ → связь ТФ → ориентир → фигуры и пробои),
// и на тех же закрытиях добавляет каналы Этапа 1 (метод v2) 4H и 1H.
// На каждом закрытии 1H (в тестовом периоде) отдаёт одну запись карты —
// договор выхода GEO-OUT v1 (Docs/RK_STAGE1_GEOMETRY.md §7) + каналы.
//
// Код тренажёра подключается КАК ЕСТЬ (ничего в нём не меняется). Без плеера и картинок.
// Папка тренажёра: RK_TRAINER_DIR или ..\Trainer рядом со Stage3Test.
// ============================================================================

const path = require('path');
const CH = require('./channels');

const TRAINER_DIR = process.env.RK_TRAINER_DIR
  ? path.resolve(process.env.RK_TRAINER_DIR)
  : path.resolve(__dirname, '..', '..', 'Trainer');

function trainer(mod) {
  try { return require(path.join(TRAINER_DIR, mod)); }
  catch (e) { throw new Error(`[Map1] Failed to load trainer module ${mod} from ${TRAINER_DIR}: ${e.message}`); }
}
const cfg = trainer('config');
const { loadCoin } = trainer('core/data');
const { Clock } = trainer('core/clock');
const G = trainer('core/geometry');
const { findFigures, lineOf } = trainer('core/figures');
const { Forecaster } = trainer('core/forecast');

const FC = cfg.FORECAST;
const N_LEGS = 6, N_NODES = 6;                       // «последние N» в выходе (GEO-OUT §7: legs, lastNodes)
const tfMs = tf => cfg.TFS.find(x => x.name === tf).ms;
const median = a => { if (!a.length) return NaN; const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Ритм ТФ (GEO-OUT [новое]): та же формула, что внутри прогноза тренажёра (forecast.js tryBuild).
function rhythmOf(m, dir) {
  const legs = m.legs.filter(l => l.big && l.dir === dir).slice(-FC.RHYTHM_LEGS);
  if (legs.length < FC.RHYTHM_MIN) return null;
  const med = median(legs.map(l => Math.abs(Math.log(l.p1 / l.p0))));
  return { medPct: (Math.exp((dir === 'up' ? 1 : -1) * med) - 1) * 100, legsPct: legs.map(l => l.pct) };
}

// Карта ТФ в выход (GEO-OUT maps[tf]). Мёртвые зоны не передаём (как плеер тренажёра для младших ТФ).
function mapOut(m) {
  if (!m || !m.ready) return { ready: false, reason: m ? m.reason : 'нет карты' };
  return {
    ready: true, tol: m.tol, medRange: m.medRange, price: m.price,
    zones: m.floors.filter(f => f.status !== 'мёртв').map(f => ({
      lvl: f.lvl, lo: f.lo, hi: f.hi, visits: f.visits, reacts: f.reacts, epochs: f.epochs, status: f.status,
      roleChanged: f.roleChanged, firstT: f.firstT, lastT: f.lastT, lastFrom: f.lastFrom,
      insideOf: f.insideOf || [] })),
    legs: m.legs.slice(-N_LEGS).map(({ t0, p0, t1, p1, dir, pct, big }) => ({ t0, p0, t1, p1, dir, pct, big })),
    rhythm: { up: rhythmOf(m, 'up'), down: rhythmOf(m, 'down') },
    lastNodes: m.nodes.slice(-N_NODES),
  };
}

// Пробой/прогноз тренажёра в выход (GEO-OUT breakouts[] / active).
function brOut(r) {
  return {
    id: r.id || null, tf: r.tf, dir: r.dir, t: r.createdT, price: r.price,
    broken: r.broken, brokenAll: r.brokenAll,
    target: r.target ? { tf: r.target.tf, p: r.target.p, lo: r.target.lo, hi: r.target.hi, epochs: r.target.epochs,
      edge: r.target.edge, edgePct: r.target.edgePct, pct: r.target.pct } : null,
    path: (r.path || []).map(s => ({ p: s.p, pct: s.pct, tf: s.tf, epochs: s.epochs })),
    invalid: r.behind ? r.behind.invalid : null, invalidPct: r.behind ? r.behind.pct : null,
    rel: r.rel, prob: r.stats ? r.stats.rel : null, factors: r.factors || null, stats: r.stats || null,
    rhythmMedPct: r.rhythm ? r.rhythm.medPct : null, typMovePct: r.typMovePct, far: r.far, horizonH: r.horizonH,
    refusal: r.reason || null, shown: !!r.id,
  };
}

// ---------- каналы на закрытии ТФ ----------
// P — prep() метода по всему архиву; свеча с индексом t зависит только от своих 5m (будущего не видит).
function searchClose(P, now) {
  let lo = 0, hi = P.closeT.length - 1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (P.closeT[m] === now) return m; if (P.closeT[m] < now) lo = m + 1; else hi = m - 1; }
  return -1;
}
function channelOut(P, t, c, prev) {
  const S = P.S, close = S.c[t];
  const out = { tf: P.tf, t: P.closeT[t], price: close, found: c ? (c.full ? 'канал' : 'предполагаемый') : 'канала нет' };
  // Пробой (метод §7) вживую: закрытие этой свечи за линией ПРОШЛОГО главного канала дальше 15% ширины.
  const br = prev ? CH.breakout(S, prev.c, prev.t, 1) : null;
  out.broke = br ? { dir: br.dir, startT: P.closeT[prev.c.s], G: prev.c.G } : null;
  if (!c) return out;
  const atT = e => Math.exp(c.k * t + c[e]);
  Object.assign(out, {
    G: c.G, main: c.G === 'L' ? 'по впадинам' : 'по вершинам',
    startT: P.closeT[c.s], ends: c.tm.map(i => P.closeT[i]), tips: c.tf.map(i => P.closeT[i]),
    slopePct: c.k * 100, widthPct: (Math.exp(c.top - c.bot) - 1) * 100,
    top: atT('top'), bot: atT('bot'),
    pos: (Math.log(close) - (c.k * t + c.bot)) / (c.top - c.bot),   // 0 = нижняя линия, 1 = верхняя
    line: { k: c.k, top: c.top, bot: c.bot, i0: t },                 // лог-линия: ln(цена) = k·i + top/bot, i — номер свечи ТФ в архиве (i0 — «сейчас»)
  });
  return out;
}

// ---------- прогон ----------
// opts: { months, onClose(closedTFs, clock, now, warm), onMaps(closedGeoTFs, maps, now, warm),
//         onTestStart(maps, histEnd), onRecord(rec) } — все наблюдатели только читают. Возвращает итог прогона.
function runCoin(sym, opts = {}) {
  const d = loadCoin(sym);
  const PCH = { '4h': CH.prep(d, '4h'), '1h': CH.prep(d, '1h') };
  const chState = { '4h': null, '1h': null };      // последний посчитанный канал ТФ: { t, c, out }

  // --- дальше — цикл Trainer/replay.js без плеера (порядок шагов сохранён) ---
  const clock = new Clock([d]);
  const testStart = clock.historyEnd;
  clock.historyEnd = testStart - FC.WARMUP_DAYS * 86400000;
  clock.warmup();
  let warm = true;

  const ser = {}; for (const tf of G.GEO_TFS) ser[tf] = clock.series(sym, tf);
  const maps = G.mapCoin(ser);
  const fc = new Forecaster(sym);
  fc.warm = true;
  const figs = {}; for (const tf of cfg.FIGURES.TFS) figs[tf] = [];
  const se5 = clock.series(sym, '5m');

  let nRec = 0, trackedSeen = 0, refusalsSeen = 0, lastRecT = -Infinity;
  const stamp = { breakouts: 0, shown: 0, refusals: 0, resolved: 0, figures: 0 };

  clock.on('bar', ev => {
    const closedAll = ev.closed[sym];
    if (!closedAll) return;
    // внешний наблюдатель закрытий ТФ (Этап 2 «в уме»); на тренажёр не влияет
    if (opts.onClose) opts.onClose(closedAll, clock, ev.now, warm);
    // 1) сторож
    const i = se5.length - 1;
    const bar = { h: se5.h[i], l: se5.l[i], c: se5.c[i] };
    fc.watch(bar, ev.now);

    // каналы закрывшихся 4H/1H (до выхода записи; на сам тренажёр не влияют)
    for (const tf of ['4h', '1h']) {
      if (!closedAll.includes(tf)) continue;
      const P = PCH[tf], t = searchClose(P, ev.now);
      if (t < CH.SCREEN) { chState[tf] = null; continue; }
      const c = CH.channelAt(P, t);
      const prev = chState[tf] && chState[tf].c && chState[tf].t === t - 1 ? chState[tf] : null;
      chState[tf] = { t, c, out: channelOut(P, t, c, prev) };
    }

    // 2) пересчёт карт закрывшихся ТФ
    const closed = closedAll.filter(tf => G.GEO_TFS.includes(tf));
    if (!closed.length) return;
    for (const tf of closed) maps[tf] = G.mapTF(clock.series(sym, tf), tf);
    G.linkTFs(maps);
    if (opts.onMaps) opts.onMaps(closed, maps, ev.now, warm);   // наблюдатель (плеер стенда); на тренажёр не влияет
    // 3) ориентир
    for (const tf of closed) if (tf === '4h' || tf === '1d') fc.updateOrient(tf, maps, clock.series(sym, tf), ev.now);
    // 4) фигуры и прогноз на закрытии 1H / 4H
    const newFigs = [];
    for (const tf of closed) {
      if (!cfg.FIGURES.TFS.includes(tf) || !maps[tf].ready) continue;
      figs[tf] = findFigures(maps[tf].nodes, lineOf(clock.series(sym, tf)), tfMs(tf), maps[tf].tol);
      for (const g of fc.noteFigures(tf, figs[tf], maps, ev.now)) newFigs.push(g);
      fc.tryBuild(tf, maps, figs[tf], clock.series(sym, '1d'), clock.series(sym, tf), bar.c, ev.now);
    }

    // --- запись карты: на каждом закрытии 1H в тестовом периоде ---
    if (warm || !closed.includes('1h')) return;
    const newTracked = fc.tracked.slice(trackedSeen); trackedSeen = fc.tracked.length;
    const newRefusals = fc.refusals.slice(refusalsSeen); refusalsSeen = fc.refusals.length;
    const resolved = fc.tracked.filter(r => r.outcome && !r.warm && r.outcome.t > lastRecT && r.outcome.t <= ev.now)
      .map(r => ({ id: r.id || null, tf: r.tf, createdT: r.createdT, type: r.outcome.type, t: r.outcome.t, hours: r.outcome.hours,
        progressPct: r.outcome.progressPct, mfePct: r.mfePct, maePct: r.maePct }));
    lastRecT = ev.now;
    const rec = {
      version: 'GEO-OUT v1 + каналы (ТЕСТ)', logic: cfg.LOGIC_VERSION, coin: sym, t: ev.now,
      closed: closed.slice(), price: bar.c,
      maps: Object.fromEntries(G.GEO_TFS.map(tf => [tf, mapOut(maps[tf])])),
      orient: { '4h': fc.orient['4h'] || null, '1d': fc.orient['1d'] || null },
      breakouts: [...newTracked.map(brOut), ...newRefusals.map(brOut)],
      active: { '1h': fc.active['1h'] ? brOut(fc.active['1h']) : null, '4h': fc.active['4h'] ? brOut(fc.active['4h']) : null },
      resolved,
      figures: newFigs.map(g => ({ id: g.id, tf: g.tf, kind: g.kind, dir: g.dir, neck: g.neck, extreme: g.extreme,
        lenPct: g.lenPct, target: g.target, tBreak: g.tBreak, zonesAtTarget: g.zonesAtTarget })),
      channels: { '4h': chState['4h'] ? chState['4h'].out : null, '1h': chState['1h'] ? chState['1h'].out : null },
    };
    stamp.breakouts += newTracked.length; stamp.shown += newTracked.filter(r => r.id).length;
    stamp.refusals += newRefusals.length; stamp.resolved += resolved.length; stamp.figures += newFigs.length;
    nRec++;
    if (opts.onRecord) opts.onRecord(rec);
  });

  clock.runUntil(testStart);          // разогрев
  warm = false;
  const histEnd = clock.now;
  lastRecT = histEnd;
  trackedSeen = fc.tracked.length;    // пробои разогрева — только статистика, в записи не идут
  refusalsSeen = fc.refusals.length;
  fc.startTest();
  if (opts.onTestStart) opts.onTestStart(maps, histEnd);
  const endT = opts.months ? clock.nextStepEnd(opts.months) : clock.lastT + cfg.BASE_MS;
  clock.runUntil(endT);

  return { coin: sym, logic: cfg.LOGIC_VERSION, testFrom: histEnd, testTo: clock.now, records: nRec, ...stamp, fc, clock, figsAll: fc.figs };
}

module.exports = { runCoin, TRAINER_DIR, trainer, cfg };
