// Stage3Test: файл перенесён БЕЗ ИЗМЕНЕНИЙ из Stage2/core/indicators.js (архив Рагима Stage2.7z, 05.10.2026).
'use strict';
// ============================================================================
// core/indicators.js — индикаторы одного ТФ, по одной ЗАКРЫТОЙ свече.
// Каждая кривая хранится целиком (история кривой, а не последнее число).
// Пока индикатор не разогнан — значение null («не готово»), без фальшивых 50.
// Формулы: EMA (затравка — SMA первых p), RSI/ATR/ADX по Уайлдеру,
// StochRSI 14/14/3/3 как в TradingView, Боллинджер 20/2 (стандартное отклонение
// по генеральной совокупности, как в TradingView).
// MACD хранится в двух видах: сырой (единицы цены) и нормированный —
// в % от цены закрытия, чтобы сравнивать монеты и прошлое одной монеты.
// ============================================================================

class Ema {
  constructor(p) { this.p = p; this.k = 2 / (p + 1); this.n = 0; this.sum = 0; this.v = null; }
  push(x) {
    if (x == null) return this.v;
    if (this.v === null) {
      this.n++; this.sum += x;
      if (this.n === this.p) this.v = this.sum / this.p;
      return this.v;
    }
    this.v = x * this.k + this.v * (1 - this.k);
    return this.v;
  }
}

// Уайлдер: первые p значений — среднее, дальше (prev*(p-1)+x)/p
class Wilder {
  constructor(p) { this.p = p; this.n = 0; this.sum = 0; this.v = null; }
  push(x) {
    if (this.v === null) {
      this.n++; this.sum += x;
      if (this.n === this.p) this.v = this.sum / this.p;
      return this.v;
    }
    this.v = (this.v * (this.p - 1) + x) / this.p;
    return this.v;
  }
}

class Sma {
  constructor(p) { this.p = p; this.buf = []; this.sum = 0; }
  push(x) {
    if (x == null) return null;
    this.buf.push(x); this.sum += x;
    if (this.buf.length > this.p) this.sum -= this.buf.shift();
    return this.buf.length === this.p ? this.sum / this.p : null;
  }
}

class IndTF {
  constructor(name, P) {
    this.name = name;
    this.P = P;
    const [f, s, sg] = P.MACD;
    this.e200 = new Ema(P.EMA_SLOW);
    this.eF = new Ema(f); this.eS = new Ema(s); this.eSig = new Ema(sg);
    this.rsiUp = new Wilder(P.RSI); this.rsiDn = new Wilder(P.RSI);
    this.rsiWin = [];
    this.kSma = new Sma(P.STOCH[1]); this.dSma = new Sma(P.STOCH[2]);
    this.bbWin = [];
    this.atrW = new Wilder(P.ATR);
    this.pdmW = new Wilder(P.ADX); this.ndmW = new Wilder(P.ADX); this.trW = new Wilder(P.ADX);
    this.adxW = new Wilder(P.ADX);
    this.prev = null;
    // История кривых (по индексу закрытой свечи ТФ)
    this.ema200 = []; this.macd = []; this.sig = []; this.hist = [];
    this.macdN = []; this.sigN = []; this.histN = [];
    this.rsi = []; this.k = []; this.d = [];
    this.bbU = []; this.bbM = []; this.bbL = []; this.bbW = [];
    this.atr = []; this.adx = []; this.pdi = []; this.ndi = [];
  }

  // Подать одну закрытую свечу ТФ
  push(o, h, l, c) {
    const P = this.P, pr = this.prev;
    // --- EMA 200 ---
    this.ema200.push(this.e200.push(c));
    // --- MACD ---
    const ef = this.eF.push(c), es = this.eS.push(c);
    const m = (ef !== null && es !== null) ? ef - es : null;
    const sg = m !== null ? this.eSig.push(m) : null;
    this.macd.push(m); this.sig.push(sg);
    this.hist.push(m !== null && sg !== null ? m - sg : null);
    const nz = x => x === null ? null : x / c * 100;
    this.macdN.push(nz(m)); this.sigN.push(nz(sg));
    this.histN.push(m !== null && sg !== null ? nz(m - sg) : null);
    // --- RSI (Уайлдер) ---
    let rsi = null;
    if (pr) {
      const ch = c - pr.c;
      const up = this.rsiUp.push(Math.max(ch, 0)), dn = this.rsiDn.push(Math.max(-ch, 0));
      if (up !== null && dn !== null) rsi = dn === 0 ? 100 : (up === 0 ? 0 : 100 - 100 / (1 + up / dn));
    }
    this.rsi.push(rsi);
    // --- StochRSI ---
    let k = null, d = null;
    if (rsi !== null) {
      this.rsiWin.push(rsi);
      if (this.rsiWin.length > P.STOCH[0]) this.rsiWin.shift();
      if (this.rsiWin.length === P.STOCH[0]) {
        const lo = Math.min(...this.rsiWin), hi = Math.max(...this.rsiWin);
        const st = hi === lo ? 0 : (rsi - lo) / (hi - lo) * 100;
        k = this.kSma.push(st);
        d = k !== null ? this.dSma.push(k) : null;
      }
    }
    this.k.push(k); this.d.push(d);
    // --- Боллинджер ---
    this.bbWin.push(c);
    if (this.bbWin.length > P.BB[0]) this.bbWin.shift();
    if (this.bbWin.length === P.BB[0]) {
      const n = this.bbWin.length;
      const mean = this.bbWin.reduce((a, b) => a + b, 0) / n;
      const sd = Math.sqrt(this.bbWin.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n);
      const u = mean + P.BB[1] * sd, lw = mean - P.BB[1] * sd;
      this.bbU.push(u); this.bbM.push(mean); this.bbL.push(lw); this.bbW.push((u - lw) / mean * 100);
    } else { this.bbU.push(null); this.bbM.push(null); this.bbL.push(null); this.bbW.push(null); }
    // --- ATR и ADX (Уайлдер) ---
    let atr = null, adx = null, pdi = null, ndi = null;
    if (pr) {
      const tr = Math.max(h - l, Math.abs(h - pr.c), Math.abs(l - pr.c));
      atr = this.atrW.push(tr);
      const upMove = h - pr.h, dnMove = pr.l - l;
      const pdm = (upMove > dnMove && upMove > 0) ? upMove : 0;
      const ndm = (dnMove > upMove && dnMove > 0) ? dnMove : 0;
      const sTr = this.trW.push(tr), sP = this.pdmW.push(pdm), sN = this.ndmW.push(ndm);
      if (sTr !== null && sTr > 0) {
        pdi = 100 * sP / sTr; ndi = 100 * sN / sTr;
        const dx = (pdi + ndi) > 0 ? 100 * Math.abs(pdi - ndi) / (pdi + ndi) : 0;
        adx = this.adxW.push(dx);
      }
    }
    this.atr.push(atr); this.adx.push(adx); this.pdi.push(pdi); this.ndi.push(ndi);
    this.prev = { o, h, l, c };
  }

  // v0.2: значения по НЕЗАВЕРШЁННОЙ свече (собранной из закрытых 5m) — без записи.
  // Подаём свечу, читаем последние значения, откатываем всё назад.
  peek(o, h, l, c) {
    const save = {
      e200: { ...this.e200 }, eF: { ...this.eF }, eS: { ...this.eS }, eSig: { ...this.eSig },
      rsiUp: { ...this.rsiUp }, rsiDn: { ...this.rsiDn }, rsiWin: this.rsiWin.slice(),
      kSma: { ...this.kSma, buf: this.kSma.buf.slice() }, dSma: { ...this.dSma, buf: this.dSma.buf.slice() },
      bbWin: this.bbWin.slice(), atrW: { ...this.atrW }, pdmW: { ...this.pdmW }, ndmW: { ...this.ndmW },
      trW: { ...this.trW }, adxW: { ...this.adxW }, prev: this.prev,
    };
    this.push(o, h, l, c);
    const out = {};
    for (const k of IndTF.CURVES) out[k] = this[k].pop();
    for (const k of Object.keys(save)) {
      if (k === 'prev' || k === 'rsiWin' || k === 'bbWin') this[k] = save[k];
      else Object.assign(this[k], save[k]);
    }
    return out;
  }

  get length() { return this.ema200.length; }
  last(arr, back = 0) { const i = arr.length - 1 - back; return i >= 0 ? arr[i] : null; }
  // Готово всё, что нужно для прогноза
  ready() {
    return [this.ema200, this.macd, this.sig, this.k, this.d, this.bbU, this.atr, this.adx]
      .every(a => a.length && a[a.length - 1] !== null);
  }
}

IndTF.CURVES = ['ema200', 'macd', 'sig', 'hist', 'macdN', 'sigN', 'histN', 'rsi', 'k', 'd',
  'bbU', 'bbM', 'bbL', 'bbW', 'atr', 'adx', 'pdi', 'ndi'];

module.exports = { IndTF, Ema, Wilder, Sma };
