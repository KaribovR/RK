'use strict';
// ============================================================================
// Stage3Test/core/mind2.js — ЭТАП 2 «В УМЕ» (ТЕСТ). Только сбор, без голосов и без прогноза.
// Договор: Docs/RK_STAGE12_CONTRACT_НЕ_ДЕЙСТВУЕТ.md §0, §1.1, §2, §3, §5 (правки 02.12.2026).
//
// На графике этого нет — только в расчёте (договор §0 п.3, §5).
//   • индикаторы 1H / 4H / 1D по закрытым свечам (Stage2/core/indicators.js, без изменений);
//   • знак EMA 9 1D (итог Этапа 2, пункт 5);
//   • числовые зоны 4H (итог RSI/MACD §2.1) и «твёрдые» зоны (договор §2);
//   • числовой импульс 1H 3 ATR и развилка (итог RSI/MACD §6.1) и «твёрдый» импульс (договор §3);
//   • трендовая из канала Этапа 1 (договор §1.1) и лампа «канал против знака EMA».
//
// [РЕКОНСТРУКЦИЯ] — места, где итог Этапа 2 описывает правило словами, а код тестов
// (Python в облаке) не сохранён. Сделано самым прямым прочтением; проверяется сверкой
// с цифрами итогов (tools/mind2_check.js).
// ============================================================================

const { IndTF, Ema } = require('./indicators');

const IND_P = { EMA_SLOW: 200, MACD: [12, 26, 9], RSI: 14, STOCH: [14, 3, 3], BB: [20, 2], ATR: 14, ADX: 14 }; // Stage2/config.js
const DAY = 86400000, H1 = 3600000;

// --- константы итогов Этапа 2 и договора (менять только с согласия Рагима) ---
const EMA_SIGN_P = 9, EMA_SIGN_THR = 0.2;   // знак: кончик EMA 9 1D, «горизонтально» < 0.2 × ATR14 1D (итог EMA §2, порог рабочий)
const EMA50_P = 50;                          // EMA50 1H (развилки §6.3)
const Z_PIV = 3, Z_DAYS = 60, Z_TOL_ATR = 0.25, Z_MIN_TOUCH = 3, Z_GAP = DAY;   // числовые зоны 4H (§2.1)
const IMP_ATR = 3;                           // импульс 1H: разворот подтверждён отходом на 3 ATR (§6.1)
const FIRM_IMP_H = 3, FIRM_IMP_ATR = 1;      // «твёрдый» импульс: 3 свечи 1H, 1 ATR 1H (договор §3, рабочие)
const FLAT_W = 0.5;                          // трендовая «горизонтально»: сдвиг < 0.5 ширины канала (договор §1.1, рабочий)

const last = a => a.length ? a[a.length - 1] : null;

class Mind2 {
  constructor(sym) {
    this.sym = sym;
    this.ind = { '1h': new IndTF('1h', IND_P), '4h': new IndTF('4h', IND_P), '1d': new IndTF('1d', IND_P) };
    this.ema9d = new Ema(EMA_SIGN_P); this.ema9dArr = [];
    this.ema50h = new Ema(EMA50_P); this.ema50hArr = [];
    // числовые зоны: подтверждённые макушки/впадины 4H
    this.piv = [];                 // { t, p, kind:'H'|'L', confT }
    // числовой импульс 1H (зигзаг 3 ATR по high/low)
    this.zz = null;                // { dir, extP, extT } — текущий незакрытый ход
    this.pivots1h = [];            // подтверждённые развороты: { t, p, kind, confT }
    this.fork = null;              // состояние развилки после последнего Э
    this.forks = [];               // события развилки: { t, dir, A, E, K }
    this.signHist = [];            // знак EMA по записям (для сводки)
  }

  // Подать закрывшиеся ТФ (вызывается на каждом баре, в т.ч. в разогреве).
  onClose(closed, clock) {
    for (const tf of ['1h', '4h', '1d']) {
      if (!closed.includes(tf)) continue;
      const s = clock.series(this.sym, tf), i = s.c.length - 1;
      this.ind[tf].push(s.o[i], s.h[i], s.l[i], s.c[i]);
      if (tf === '1d') this.ema9dArr.push(this.ema9d.push(s.c[i]));
      if (tf === '1h') { this.ema50hArr.push(this.ema50h.push(s.c[i])); this._impulse(s, i); }
      if (tf === '4h') this._pivot4h(s, i);
    }
  }

  // ---------- числовые зоны 4H (итог §2.1) ----------
  // Макушка/впадина 4H: high/low свечи — крайний в окне ±3 свечи; подтверждается через 3 свечи после.
  // [РЕКОНСТРУКЦИЯ] берутся тени (high/low), строгий максимум слева, нестрогий справа.
  _pivot4h(s, i) {
    const j = i - Z_PIV;
    if (j < Z_PIV) return;
    let isH = true, isL = true;
    for (let k = j - Z_PIV; k <= j + Z_PIV; k++) {
      if (k === j) continue;
      if (k < j ? s.h[k] >= s.h[j] : s.h[k] > s.h[j]) isH = false;
      if (k < j ? s.l[k] <= s.l[j] : s.l[k] < s.l[j]) isL = false;
    }
    const confT = s.t[i] + s.ms;
    if (isH) this.piv.push({ t: s.t[j], p: s.h[j], kind: 'H', confT });
    if (isL) this.piv.push({ t: s.t[j], p: s.l[j], kind: 'L', confT });
  }

  // Зоны на момент now: макушки И впадины за 60 дней; зона = 3+ касания на одной высоте ±0.25 ATR 4H,
  // касания разнесены хотя бы на сутки. [РЕКОНСТРУКЦИЯ] центр — каждая точка; пересекающиеся зоны сливаются.
  // Ширина зоны: 'B' (основной, решение Рагима 03.12 после сверки на SOL: 24% часов в зоне против ≈29% в итоге)
  // — от нижнего до верхнего касания; 'A' — центр ±0.25 ATR 4H (41.6%, отвергнут, оставлен для сравнения).
  numericZones(now, variant = 'B') {
    const atr = last(this.ind['4h'].atr);
    if (!atr) return [];
    const pts = this.piv.filter(p => p.confT <= now && p.t >= now - Z_DAYS * DAY);
    const tol = Z_TOL_ATR * atr, raw = [];
    for (const c of pts) {
      const mem = pts.filter(p => Math.abs(p.p - c.p) <= tol).sort((a, b) => a.t - b.t);
      let n = 0, lastT = -Infinity;
      for (const m of mem) if (m.t - lastT >= Z_GAP) { n++; lastT = m.t; }
      if (n < Z_MIN_TOUCH) continue;
      if (variant === 'B') raw.push({ lo: Math.min(...mem.map(m => m.p)), hi: Math.max(...mem.map(m => m.p)), touches: n });
      else raw.push({ lo: c.p - tol, hi: c.p + tol, touches: n });
    }
    raw.sort((a, b) => a.lo - b.lo);
    const out = [];
    for (const z of raw) {
      const o = out[out.length - 1];
      if (o && z.lo <= o.hi) { o.hi = Math.max(o.hi, z.hi); o.touches = Math.max(o.touches, z.touches); }
      else out.push({ ...z });
    }
    return out;
  }

  // ---------- числовой импульс 1H (итог §6.1) ----------
  // Зигзаг по high/low 1H: разворот подтверждён, когда цена отошла от крайней точки на 3 ATR14 1H.
  // Подтверждённый разворот = Э (конец импульса A→Э); дальше — коррекция Э→К.
  // Развилка: после подтверждения Э гистограмма MACD 1H побывала против импульса и вернулась на его сторону.
  // [РЕКОНСТРУКЦИЯ] ATR — на свече подтверждения; одна развилка на один Э (первое возвращение).
  _impulse(s, i) {
    const atr = last(this.ind['1h'].atr);
    const hist = last(this.ind['1h'].hist);
    const h = s.h[i], l = s.l[i], t = s.t[i], confT = t + s.ms;
    if (!atr) { this.zz = null; return; }
    if (!this.zz) { this.zz = { dir: s.c[i] >= s.o[i] ? 'up' : 'down', extP: s.c[i] >= s.o[i] ? h : l, extT: t }; return; }
    const z = this.zz;
    if (z.dir === 'up') {
      if (h > z.extP) { z.extP = h; z.extT = t; }
      else if (z.extP - l >= IMP_ATR * atr) {
        this.pivots1h.push({ t: z.extT, p: z.extP, kind: 'H', confT });
        this._newE('up');
        this.zz = { dir: 'down', extP: l, extT: t };
      }
    } else {
      if (l < z.extP) { z.extP = l; z.extT = t; }
      else if (h - z.extP >= IMP_ATR * atr) {
        this.pivots1h.push({ t: z.extT, p: z.extP, kind: 'L', confT });
        this._newE('down');
        this.zz = { dir: 'up', extP: h, extT: t };
      }
    }
    // развилка
    const f = this.fork;
    if (f && !f.done && hist !== null) {
      const sideImp = f.dir === 'up' ? hist > 0 : hist < 0;
      if (!sideImp) f.against = true;
      else if (f.against) { f.done = true; this.forks.push({ t: confT, dir: f.dir, A: f.A, E: f.E, K: { t: this.zz.extT, p: this.zz.extP } }); }
    }
  }
  _newE(dir) {
    const P = this.pivots1h, E = P[P.length - 1], A = P.length >= 2 ? P[P.length - 2] : null;
    this.fork = { dir, A, E, against: false, done: false };
  }

  // Импульс «на сейчас»: последний подтверждённый Э, A перед ним, К — крайняя точка коррекции.
  impulseNow(price) {
    const f = this.fork;
    if (!f || !f.A) return null;
    const K = this.zz ? { t: this.zz.extT, p: this.zz.extP } : null;
    const toE = Math.abs(f.E.p - price), toK = K ? Math.abs(price - K.p) : 0;
    return { dir: f.dir, A: f.A, E: f.E, K, pathShare: toE + toK > 0 ? toE / (toE + toK) : null, fork: f.done };
  }

  // ---------- знак EMA 9 1D (итог EMA §2) ----------
  // Кончик вверх ⇔ цена выше вчерашней точки EMA 9; «горизонтально» — |цена − вчерашняя EMA 9| < 0.2 × ATR14 1D (вчерашний).
  emaSign(price) {
    const e = last(this.ema9dArr), atr = last(this.ind['1d'].atr);
    if (e == null || atr == null) return null;
    const d = price - e;
    return Math.abs(d) < EMA_SIGN_THR * atr ? 'горизонтально' : (d > 0 ? 'вверх' : 'вниз');
  }
}

// ---------- трендовая из канала (договор §1.1) ----------
// Канал или «предполагаемый» — даёт трендовую; «канала нет» — трендовой нет.
// Горизонтально: |наклон| × (свечей от начала до «сейчас») < 0.5 × ширина (всё в логарифме цены).
function trendOf(chOut, tfMs) {
  if (!chOut || !chOut.line) return null;
  const n = Math.round((chOut.t - chOut.startT) / tfMs);
  const shift = Math.abs(chOut.line.k) * n, W = chOut.line.top - chOut.line.bot;
  return shift < FLAT_W * W ? 'горизонтально' : (chOut.line.k > 0 ? 'вверх' : 'вниз');
}

// ---------- «твёрдые» объекты ----------
// Зоны (договор §2): геометрическая зона Этапа 1 и числовая пересекаются по цене хотя бы краем.
function firmZones(maps, nz) {
  const out = [];
  for (const tf of Object.keys(maps)) {
    const m = maps[tf];
    if (!m.ready) continue;
    for (const z of m.zones) if (nz.some(n => n.lo <= z.hi && n.hi >= z.lo)) out.push({ tf, lvl: z.lvl, lo: z.lo, hi: z.hi });
  }
  return out;
}
// Импульс (договор §3): та же сторона, Э не дальше 3 свечей 1H и 1 ATR 1H от конца ноги Этапа 1 (карта 1H).
function firmImpulse(imp, map1h, atr1h) {
  if (!imp || !map1h || !map1h.ready || !atr1h) return null;
  const leg = map1h.legs.slice().reverse().find(l => l.dir === imp.dir &&
    Math.abs(l.t1 - imp.E.t) <= FIRM_IMP_H * H1 && Math.abs(l.p1 - imp.E.p) <= FIRM_IMP_ATR * atr1h);
  return leg ? { t0: leg.t0, t1: leg.t1, p1: leg.p1, big: leg.big } : null;
}

// Снимок индикаторов по последней закрытой свече ТФ
function snap(ind) {
  const pick = k => last(ind[k]);
  return { macd: pick('macd'), sig: pick('sig'), hist: pick('hist'), rsi: pick('rsi'), k: pick('k'), d: pick('d'),
    atr: pick('atr'), adx: pick('adx'), pdi: pick('pdi'), ndi: pick('ndi'), bbU: pick('bbU'), bbM: pick('bbM'), bbL: pick('bbL') };
}

// Сборка «в уме» к записи карты Этапа 1 (вызывается на закрытии 1H).
function mindRecord(M, rec) {
  const price = rec.price, nz = M.numericZones(rec.t);
  const imp = M.impulseNow(price), atr1h = last(M.ind['1h'].atr);
  const sign = M.emaSign(price);
  const tr4 = trendOf(rec.channels['4h'], 4 * H1), tr1 = trendOf(rec.channels['1h'], H1);
  const lamp = tr4 && sign && tr4 !== 'горизонтально' && sign !== 'горизонтально' && tr4 !== sign;
  M.signHist.push(sign);
  return {
    emaSign: sign,
    trend: { for1h4h: tr4, for5m15m: tr1, lamp: !!lamp },       // lamp: канал 4H и знак EMA смотрят в разные стороны
    numericZones: nz, inNumericZone: nz.some(z => price >= z.lo && price <= z.hi),
    firmZones: firmZones(rec.maps, nz),
    impulse: imp, firmImpulse: firmImpulse(imp, rec.maps['1h'], atr1h),
    forkNow: M.forks.length && last(M.forks).t === rec.t ? last(M.forks) : null,
    ema50h: last(M.ema50hArr),
    ind: { '1h': snap(M.ind['1h']), '4h': snap(M.ind['4h']), '1d': snap(M.ind['1d']) },
  };
}

module.exports = { Mind2, mindRecord, trendOf, firmZones, firmImpulse, IND_P };
