'use strict';
// ============================================================================
// Stage3Test/tools/channels_check.js — проверка переноса каналов (Python → Node).
//
//   node tools/channels_check.js <МОНЕТА> "ДД.ММ.ГГГГ ЧЧ:ММ" [--reveal] [--tf 4h|1h]
//        канал «на сейчас» (время UTC; «сейчас» = последняя закрытая свеча не позже момента)
//   node tools/channels_check.js --etalon
//        10 кадров эталона 1000PEPEUSDT 4H (метод v2 §9) — сверка: СОВПАЛО / НЕ СОВПАЛО
//
// Архив читается кодом тренажёра (Trainer/core/data.js): папка монет — RK_KLINES_DIR
// или RK_DATA_DIR\klines_5m (как у тренажёра).
// ============================================================================

const path = require('path');
const ch = require('../core/channels');
let loadCoin;
try {
  ({ loadCoin } = require(path.join(__dirname, '..', '..', 'Trainer', 'core', 'data')));
} catch (e) {
  console.error(`[Check] Failed to load Trainer/core/data.js (папка Stage3Test должна стоять рядом с Trainer): ${e.message}`);
  process.exit(1);
}

// Эталон метода v2 §9 (1000PEPEUSDT, 4H, архив по 01.11.2026)
const ETALON = [
  ['24.04.2026 04:00', 'канал', 33, 'вниз'],
  ['09.05.2026 04:00', 'канал', 10, 'вверх'],
  ['02.06.2026 08:00', 'канал', 4, 'вниз'],
  ['09.06.2026 08:00', 'канал', 15, 'вверх'],
  ['02.07.2026 12:00', 'канала нет', null, null],
  ['17.07.2026 00:00', 'канал', 2, 'вниз'],
  ['05.08.2026 16:00', 'канал', 44, 'вниз'],
  ['10.09.2026 04:00', 'предполагаемый', 48, 'вверх'],
  ['14.09.2026 20:00', 'канал', 20, 'вверх'],
  ['09.10.2026 12:00', 'предполагаемый', 13, 'вверх'],
];

function parseUTC(s) {
  const m = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})$/.exec(s.trim());
  if (!m) throw new Error(`[Check] Время "${s}" — ждали ДД.ММ.ГГГГ ЧЧ:ММ`);
  return Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5]);
}
const pad = x => String(x).padStart(2, '0');
function fmt(ms) { const d = new Date(ms); return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; }

function kind(c) { return !c ? 'канала нет' : (c.full ? 'канал' : 'предполагаемый'); }

function analyse(P, whenMs, reveal) {
  const t = ch.indexAt(P, whenMs);
  if (t < 0) throw new Error('[Check] Момент раньше начала архива');
  if (t < ch.SCREEN) throw new Error(`[Check] Мало истории: самый ранний момент ${fmt(P.closeT[ch.SCREEN])} UTC`);
  const c = ch.channelAt(P, t);
  const br = c && reveal ? ch.breakout(P.S, c, t) : null;
  return { t, c, br };
}

function describe(P, r, reveal) {
  const { t, c, br } = r;
  let s = `«сейчас» ${fmt(P.closeT[t])} UTC · ${kind(c)}`;
  if (c) {
    s += `, главная линия ${c.G === 'L' ? 'по впадинам' : 'по вершинам'}, начало ${fmt(P.closeT[c.s])}`;
    s += ` · кончиков на параллели: ${c.tf.length} · наклон ${(c.k * 100 >= 0 ? '+' : '')}${(c.k * 100).toFixed(3)}% за свечу`;
    if (reveal) s += br ? ` · пробит ${fmt(P.closeT[br.j])} ${br.dir} (через ${br.j - t} свечей)` : ' · не пробит за 90 свечей';
  }
  return s;
}

function loadPrep(sym, tf) {
  let d5;
  try { d5 = loadCoin(sym); } catch (e) { console.error(`[Check] Failed to load ${sym}: ${e.message}`); process.exit(1); }
  if (d5.gaps.length) console.log(`[Check] ${sym}: в архиве ${d5.gaps.length} разрывов — свечи берутся как есть (как в методе)`);
  return ch.prep(d5, tf);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--etalon')) {
    const P = loadPrep('1000PEPEUSDT', '4h');
    let ok = 0;
    console.log('Эталон 1000PEPEUSDT 4H (метод v2 §9):');
    ETALON.forEach(([when, eKind, eBars, eDir], n) => {
      const r = analyse(P, parseUTC(when), true);
      const gKind = kind(r.c), gBars = r.br ? r.br.j - r.t : null, gDir = r.br ? r.br.dir : null;
      const same = gKind === eKind && gBars === eBars && gDir === eDir;
      if (same) ok++;
      console.log(`${String(n + 1).padStart(2)}. ${same ? 'СОВПАЛО   ' : 'НЕ СОВПАЛО'} | ${describe(P, r, true)}` +
        (same ? '' : `\n    эталон: ${eKind}${eBars ? `, через ${eBars} свечей, ${eDir}` : ''}`));
    });
    const r9 = analyse(P, parseUTC('14.09.2026 20:00'), true);
    console.log(`\nПроверочный кадр 9 (эталон: канал, по впадинам, начало 25.08 20:00, пробит 18.09 04:00 вверх, 2 кончика, наклон −0,085%):\n   ${describe(P, r9, true)}`);
    console.log(`\nИтог: совпало ${ok} из ${ETALON.length}.`);
    return;
  }
  const pos = args.filter(a => !a.startsWith('--'));
  const tfI = args.indexOf('--tf'); const tf = tfI >= 0 ? args[tfI + 1] : '4h';
  const sym = pos[0], when = pos.find((a, i) => i > 0 && a !== tf);
  if (!sym || !when) { console.log('Запуск: node tools/channels_check.js <МОНЕТА> "ДД.ММ.ГГГГ ЧЧ:ММ" [--reveal] [--tf 4h|1h]   или   --etalon'); process.exit(1); }
  const P = loadPrep(sym, tf);
  const r = analyse(P, parseUTC(when), args.includes('--reveal'));
  console.log(`${sym} ${tf} · ${describe(P, r, args.includes('--reveal'))}`);
}

try { main(); } catch (e) { console.error(e.message); process.exit(1); }
