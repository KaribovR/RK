'use strict';
// ============================================================================
// Stage3Test/tools/mind2_check.js — проверка «Этапа 2 в уме» (ТЕСТ).
//
//   node tools/mind2_check.js <МОНЕТА> [--months N] [--dump]
//
// Прогоняет карту Этапа 1 (core/map1.js) и рядом Этап 2 «в уме» (core/mind2.js).
// Сверяет с цифрами итогов Этапа 2 (5 монет, 17.08.2025–28.09.2026 — у одной монеты
// и другого срока цифры будут не те же, но того же порядка):
//   • «в числовой зоне» ≈ 29% часов              (RSI/MACD §2.1)
//   • развилок 1H (3 ATR) ≈ 28 в месяц на монету  (RSI/MACD §6.1: 1860 на 5 монет × 13.4 мес)
//   • смен знака EMA 9 1D 6–7.5 в месяц, «горизонтально» ≈ 20%  (EMA §2)
// И показывает: «твёрдые» зоны и импульсы, трендовую из каналов, лампу «канал против EMA».
// ============================================================================

const fs = require('fs');
const path = require('path');
const { runCoin } = require('../core/map1');
const { Mind2, mindRecord, firmZones } = require('../core/mind2');

const args = process.argv.slice(2);
let months = 0;
const mi = args.indexOf('--months');
if (mi >= 0) { months = Math.max(1, parseInt(args[mi + 1], 10) || 1); args.splice(mi, 2); }
const dump = args.includes('--dump');
const sym = (args.filter(a => !a.startsWith('--'))[0] || '').toUpperCase();
if (!sym) { console.log('Запуск: node tools/mind2_check.js <МОНЕТА> [--months N] [--dump]'); process.exit(1); }

const pct = (a, b) => b ? (100 * a / b).toFixed(1) + '%' : '—';
const iso = x => new Date(x).toISOString().slice(0, 16).replace('T', ' ');

function main() {
  const M = new Mind2(sym);
  let fd = null, file = null;
  if (dump) {
    const dir = path.join(__dirname, '..', 'runs', new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-') + '_mind2');
    file = path.join(dir, `${sym}.jsonl`);
    try { fs.mkdirSync(dir, { recursive: true }); fd = fs.openSync(file, 'w'); }
    catch (e) { throw new Error(`[Mind2Check] Failed to create ${file}: ${e.message}`); }
  }
  const S = { n: 0, inZone: 0, zones: 0, firmZ: 0, geoZ: 0, imp: 0, firmImp: 0, forks: 0, signFlips: 0, signUD: 0, inZoneB: 0, zonesB: 0, firmZB: 0, signFlat: 0, signN: 0,
    tr4: {}, tr1: {}, lampBase: 0, lamp: 0, firstT: 0, lastT: 0, impKeys: new Set(), firmImpKeys: new Set() };
  let prevSign = null, prevUD = null;
  const t0 = Date.now();

  const res = runCoin(sym, {
    months,
    onClose: (closed, clock) => M.onClose(closed, clock),
    onRecord: rec => {
      const m = mindRecord(M, rec);
      if (!S.n) S.firstT = rec.t; S.lastT = rec.t; S.n++;
      if (m.inNumericZone) S.inZone++;
      S.zones += m.numericZones.length;
      const geo = Object.values(rec.maps).reduce((a, x) => a + (x.ready ? x.zones.length : 0), 0);
      S.geoZ += geo; S.firmZ += m.firmZones.length;
      const nzB = M.numericZones(rec.t, 'B');                       // вариант Б — рядом, для выбора
      S.zonesB += nzB.length; S.firmZB += firmZones(rec.maps, nzB).length;
      if (nzB.some(z => rec.price >= z.lo && rec.price <= z.hi)) S.inZoneB++;
      if (m.impulse) { const k = m.impulse.E.t; S.impKeys.add(k); if (m.firmImpulse) S.firmImpKeys.add(k); }
      if (m.forkNow) S.forks++;
      if (m.emaSign) {
        S.signN++; if (m.emaSign === 'горизонтально') S.signFlat++;
        if (prevSign && m.emaSign !== prevSign) S.signFlips++;
        prevSign = m.emaSign;
        if (m.emaSign !== 'горизонтально') { if (prevUD && m.emaSign !== prevUD) S.signUD++; prevUD = m.emaSign; }
      }
      const a = m.trend.for1h4h || 'канала нет', b = m.trend.for5m15m || 'канала нет';
      S.tr4[a] = (S.tr4[a] || 0) + 1; S.tr1[b] = (S.tr1[b] || 0) + 1;
      if (m.trend.for1h4h && m.trend.for1h4h !== 'горизонтально' && m.emaSign && m.emaSign !== 'горизонтально') {
        S.lampBase++; if (m.trend.lamp) S.lamp++;
      }
      if (fd !== null) {
        try { fs.writeSync(fd, JSON.stringify({ t: rec.t, price: rec.price, channels: rec.channels, mind: m }) + '\n'); }
        catch (e) { console.error(`[Mind2Check] Failed to write record ${sym}: ${e.message}`); }
      }
    },
  });
  if (fd !== null) fs.closeSync(fd);

  const mon = (S.lastT - S.firstT) / (30.44 * 86400000);
  const per = x => (x / mon).toFixed(1);
  const fmt = o => Object.entries(o).map(([k, v]) => `${k} ${pct(v, S.n)}`).join(', ');
  console.log(`[Mind2Check] ${sym}: ${iso(res.testFrom)} → ${iso(res.testTo)}, часов ${S.n} (${mon.toFixed(1)} мес), ${((Date.now() - t0) / 1000).toFixed(0)} с`);
  console.log('');
  console.log('Сверка с итогами Этапа 2:');
  console.log(`  в числовой зоне:            А (±0.25 ATR) ${pct(S.inZone, S.n)} · Б (от касания до касания) ${pct(S.inZoneB, S.n)} часов   (итог: ≈29%)`);
  console.log(`  развилок 1H (3 ATR):        ${per(S.forks)} в месяц           (итог: ≈28 в месяц на монету)`);
  console.log(`  смен знака EMA 9 1D:        вверх↔вниз ${per(S.signUD)} в месяц, любых смен (с горизонталью) ${per(S.signFlips)}   (итог: 6–7.5; как считали — не записано)`);
  console.log(`  знак «горизонтально»:       ${pct(S.signFlat, S.signN)}               (итог: ≈20%)`);
  console.log('');
  console.log('Объединение (договор):');
  console.log(`  числовых зон в среднем:     А ${(S.zones / S.n).toFixed(1)} · Б ${(S.zonesB / S.n).toFixed(1)} на час`);
  console.log(`  «твёрдых» зон:              А ${pct(S.firmZ, S.geoZ)} · Б ${pct(S.firmZB, S.geoZ)} геометрических зон (по всем ТФ, по часам)`);
  console.log(`  числовых импульсов 1H:      ${S.impKeys.size} (${per(S.impKeys.size)} в месяц), «твёрдых» ${pct(S.firmImpKeys.size, S.impKeys.size)}`);
  console.log(`  трендовая для 1H/4H (канал 4H): ${fmt(S.tr4)}`);
  console.log(`  трендовая для 5m/15m (канал 1H): ${fmt(S.tr1)}`);
  console.log(`  лампа «канал 4H против знака EMA»: ${pct(S.lamp, S.lampBase)} часов, где оба не горизонтальны`);
  if (dump) console.log(`\n  записи (${(fs.statSync(file).size / 1048576).toFixed(1)} МБ): ${file}`);
}

try { main(); } catch (e) { console.error(e.message); process.exit(1); }
