'use strict';
// ============================================================================
// Stage3Test/core/channels.js — Каналы Этапа 1, метод «Взгляд назад от сейчас» (v2).
// Перенос на Node СТРОКА В СТРОКУ из Docs/RK_CHANNELS_METHOD_v2_2026-11-18.md §13
// (rk_channels_v2.py). Логика метода не менялась. Договор: Docs/RK_STAGE12_CONTRACT_НЕ_ДЕЙСТВУЕТ.md §1 (ТЕСТ).
//
// Отличия от Python — только технические:
//   • ТФ задаётся параметром: 4H (кончики с 1H) — как в методе; 1H (кончики с 15m) —
//     по договору §1, «точно так же, как с 4H» (решение Рагима 30.11.2026).
//   • Среднее центров 5m считается тем же порядком сложения, что numpy (pairwise),
//     чтобы числа совпадали с Python побитно.
//   • Картинки нет (боевой сканер не рисует; показ — в плеере стенда, отдельным шагом).
// Индексы свечей, «экран», явность, лестница, пробой — как в Python.
// ============================================================================

// ---------- константы метода (менять только с согласия Рагима) ----------
const H1 = 3600 * 1000;
const PRESETS = {
  '4h': { TF: 4 * H1, TF_TIP: H1 },        // метод v2 как есть
  '1h': { TF: H1, TF_TIP: H1 / 4 },        // договор §1: кончики с 15m
};
const SCREEN = 120;   // экран: текущая свеча + 120 свечей ТФ назад
const OUT = 0.15;     // зазор: линия «порезана/пробита», если цена за ней дальше 15% ширины
const TOUCH = 0.20;   // кончик «лёг на параллель», если не дальше 20% ширины от неё
const HORIZON = 90;   // пробой ищется вперёд до 90 свечей ТФ
const BASE_MS = 300000;

// ---------- сумма как в numpy (pairwise, блоки по 8) ----------
function pwSum(a, from, n) {
  if (n < 8) {
    let r = -0.0;
    for (let i = 0; i < n; i++) r += a[from + i];
    return r;
  }
  if (n <= 128) {
    const r = [];
    for (let j = 0; j < 8; j++) r[j] = a[from + j];
    let i = 8;
    for (; i < n - (n % 8); i += 8) for (let j = 0; j < 8; j++) r[j] += a[from + i + j];
    let res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
    for (; i < n; i++) res += a[from + i];
    return res;
  }
  let n2 = Math.floor(n / 2); n2 -= n2 % 8;
  return pwSum(a, from, n2) + pwSum(a, from + n2, n - n2);
}

// ---------- 1. свечи ТФ из 5m ----------
// d5 = { t, o, h, l, c, n } (как Trainer/core/data.js loadCoin).
// mid = среднее центров тел 5m ((open+close)/2) внутри свечи ТФ.
// Свеча берётся, если закрыта (пришла её последняя 5m) или за ней уже идёт следующее окно;
// незаконченная последняя — нет.
function resample(d5, ms) {
  const n = d5.n, T = d5.t;
  const cen = new Float64Array(n);
  for (let i = 0; i < n; i++) cen[i] = (d5.o[i] + d5.c[i]) / 2;
  const out = { t: [], o: [], h: [], l: [], c: [], mid: [] };
  let i = 0;
  while (i < n) {
    const bucket = Math.floor(T[i] / ms) * ms;
    let j = i;
    while (j < n && Math.floor(T[j] / ms) * ms === bucket) j++;
    if (T[j - 1] + BASE_MS >= bucket + ms || j < n) {
      let h = -Infinity, l = Infinity;
      for (let k = i; k < j; k++) { if (d5.h[k] > h) h = d5.h[k]; if (d5.l[k] < l) l = d5.l[k]; }
      out.t.push(bucket); out.o.push(d5.o[i]); out.h.push(h); out.l.push(l);
      out.c.push(d5.c[j - 1]); out.mid.push(pwSum(cen, i, j - i) / (j - i));
    }
    i = j;
  }
  return out;
}

// первый индекс, где arr[idx] >= x (numpy searchsorted, side='left')
function searchLeft(arr, x) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < x) lo = m + 1; else hi = m; }
  return lo;
}

// y — база-линия ТФ (лог); yh/yl — кончики: самая высокая/низкая точка линии младшего ТФ
// внутри свечи ТФ (лог), но не ниже/не выше точки линии ТФ.
function prep(d5, tfName = '4h') {
  const P = PRESETS[tfName];
  if (!P) throw new Error(`[Channels] Unknown TF "${tfName}", ждали 4h или 1h`);
  const S = resample(d5, P.TF), S1 = resample(d5, P.TF_TIP);
  const y = S.mid.map(Math.log), y1 = S1.mid.map(Math.log);
  const N = S.t.length, yh = new Array(N), yl = new Array(N), closeT = new Array(N);
  for (let i = 0; i < N; i++) {
    const p = searchLeft(S1.t, S.t[i]), q = searchLeft(S1.t, S.t[i] + P.TF);
    if (q > p) {
      let mx = -Infinity, mn = Infinity;
      for (let k = p; k < q; k++) { if (y1[k] > mx) mx = y1[k]; if (y1[k] < mn) mn = y1[k]; }
      yh[i] = Math.max(mx, y[i]); yl[i] = Math.min(mn, y[i]);
    } else { yh[i] = y[i]; yl[i] = y[i]; }
    closeT[i] = S.t[i] + P.TF;                     // время ЗАКРЫТИЯ свечи
  }
  return { tf: tfName, TF: P.TF, S, y, yh, yl, closeT };
}

function minRange(a, from, to) { let m = Infinity; for (let k = from; k < to; k++) if (a[k] < m) m = a[k]; return m; }
function maxRange(a, from, to) { let m = -Infinity; for (let k = from; k < to; k++) if (a[k] > m) m = a[k]; return m; }

// ---------- 2. концы и их явность ----------
// Все местные вершины (по yh) и впадины (по yl) экрана lo..t. Последняя свеча (t) концом не считается.
// Явность = min(слева, справа): насколько цена ушла от конца, прежде чем его перекрыли.
function extremes(yh, yl, lo, t) {
  const out = [];
  for (let i = lo + 1; i < t; i++) {
    if (yh[i] > yh[i - 1] && yh[i] >= yh[i + 1]) {
      let j = i - 1;
      while (j >= lo && yh[j] <= yh[i]) j--;
      const left = i > j + 1 ? yh[i] - minRange(yl, j + 1, i) : 0.0;
      let k = i + 1;
      while (k <= t && yh[k] <= yh[i]) k++;
      const right = k > i + 1 ? yh[i] - minRange(yl, i + 1, k) : 0.0;
      out.push({ e: Math.min(left, right), i, g: 'H' });
    }
    if (yl[i] < yl[i - 1] && yl[i] <= yl[i + 1]) {
      let j = i - 1;
      while (j >= lo && yl[j] >= yl[i]) j--;
      const left = i > j + 1 ? maxRange(yh, j + 1, i) - yl[i] : 0.0;
      let k = i + 1;
      while (k <= t && yl[k] >= yl[i]) k++;
      const right = k > i + 1 ? maxRange(yh, i + 1, k) - yl[i] : 0.0;
      out.push({ e: Math.min(left, right), i, g: 'L' });
    }
  }
  out.sort((x, z) => z.e - x.e);                   // устойчивая сортировка, как sorted() в Python
  return out;
}

// ---------- 3. линия по двум концам + параллель ----------
// G='L': главная линия по двум впадинам a<b, параллель — к противоположным кончикам tips.
// G='H': то же сверху (переворот знака). Возвращает канал или null.
function tryPair(yh, yl, lo, t, G, a, b, tips) {
  const len = t - lo + 1, zl = new Array(len), zu = new Array(len);
  for (let x = 0; x < len; x++) {
    if (G === 'L') { zl[x] = yl[lo + x]; zu[x] = yh[lo + x]; }
    else { zl[x] = -yh[lo + x]; zu[x] = -yl[lo + x]; }
  }
  const k = (zl[b - lo] - zl[a - lo]) / (b - a);
  const rl = new Array(len), ru = new Array(len);
  for (let x = 0; x < len; x++) { const line = zl[a - lo] + k * ((lo + x) - a); rl[x] = zl[x] - line; ru[x] = zu[x] - line; }
  const oc = tips.filter(i => i >= a);
  if (!oc.length) return null;
  let W = -Infinity;
  for (const i of oc) if (ru[i - lo] > W) W = ru[i - lo];       // параллель — через САМЫЙ ДАЛЬНИЙ кончик
  if (W <= 0) return null;
  const e = OUT * W;
  for (let x = a - lo; x < len; x++) if (rl[x] < -e || ru[x] > W + e) return null;   // график режет линию / вышел за параллель
  let s = a;                                       // начало канала: тянем назад, пока график не вышел за линии
  while (s - 1 >= lo && rl[s - 1 - lo] >= -e && ru[s - 1 - lo] <= W + e) s--;
  const tf = tips.filter(i => i >= s && ru[i - lo] >= (1 - TOUCH) * W);              // кончики, легшие на параллель
  const r0 = zl[a - lo] - k * a;
  let ky, top, bot;
  if (G === 'L') { ky = k; top = r0 + W; bot = r0; } else { ky = -k; top = -r0; bot = -(r0 + W); }
  return { G, a, b, s, k: ky, top, bot, W, tf, full: tf.length >= 2, t };
}

// ---------- 4. лестница явности: канал «на сейчас» ----------
function scan(yh, yl, t) {
  const lo = Math.max(0, t - SCREEN), ex = extremes(yh, yl, lo, t), found = [], seen = new Set();
  for (let m = 3; m <= ex.length; m++) {
    const C = ex.slice(0, m);
    for (const G of ['L', 'H']) {
      const mine = C.filter(c => c.g === G).map(c => c.i).sort((x, z) => x - z);
      const tips = C.filter(c => c.g !== G).map(c => c.i).sort((x, z) => x - z);
      if (mine.length < 2) continue;
      const a = mine[mine.length - 2], b = mine[mine.length - 1];   // два ПОСЛЕДНИХ явных конца одного вида
      const key = `${G}|${a}|${b}`;
      if (seen.has(key)) {
        const v0 = found.find(v => v.G === G && v.a === a && v.b === b);
        if (v0 && !v0.full) {                       // та же пара: новые кончики могут сделать предполагаемый каналом
          const v = tryPair(yh, yl, lo, t, G, a, b, tips);
          if (v && v.full && Math.abs(v.W - v0.W) < 1e-12) { const level = v0.level; Object.assign(v0, v, { level }); }
        }
        continue;
      }
      const v = tryPair(yh, yl, lo, t, G, a, b, tips); seen.add(key);
      if (v) { v.level = m; v.tm = [a, b]; found.push(v); }
    }
  }
  return found;
}

// Главный = первый на лестнице с 2+ кончиками на параллели; нет — первый предполагаемый; нет — null.
function mainChannel(vs) {
  return vs.find(v => v.full) || (vs.length ? vs[0] : null);
}

// ---------- 5. пробой (вперёд от «сейчас») ----------
// Пробой = первая свеча после t, чья ЦЕНА ЗАКРЫТИЯ вышла за линию дальше 15% ширины. Ложный пробой — тоже пробой.
function breakout(S, ch, t, horizon = HORIZON) {
  const end = Math.min(S.c.length, t + horizon + 1);
  for (let j = t + 1; j < end; j++) {
    const q = (Math.log(S.c[j]) - (ch.k * j + ch.bot)) / (ch.top - ch.bot);
    if (q > 1 + OUT) return { j, dir: 'вверх' };
    if (q < -OUT) return { j, dir: 'вниз' };
  }
  return null;
}

// Индекс «сейчас»: последняя свеча ТФ, закрывшаяся не позже момента whenMs. -1 — раньше архива.
function indexAt(P, whenMs) {
  let t = -1;
  for (let i = 0; i < P.closeT.length; i++) if (P.closeT[i] <= whenMs) t = i; else break;
  return t;
}

// Главный канал на свече t. null — «канала нет». Бросает ошибку, если истории меньше экрана.
function channelAt(P, t) {
  if (t < SCREEN) throw new Error(`[Channels] Мало истории: нужно ${SCREEN} свечей ${P.tf} до «сейчас»`);
  return mainChannel(scan(P.yh, P.yl, t));
}

module.exports = {
  PRESETS, SCREEN, OUT, TOUCH, HORIZON,
  pwSum, resample, prep, extremes, tryPair, scan, mainChannel, breakout, indexAt, channelAt,
};
