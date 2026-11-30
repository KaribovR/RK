'use strict';
// ============================================================================
// Stage3Test/tools/map1_check.js — проверка «одной карты Этапа 1» (ТЕСТ).
//
//   node tools/map1_check.js <МОНЕТА> [--months N] [--dump]
//
// 1) Прогоняет карту (core/map1.js): тренажёр v0.4 + каналы 4H/1H.
//    С --dump пишет записи карты (одна на закрытие 1H) в runs/<дата>_map1/<МОНЕТА>.jsonl
//    (~25 КБ на запись, ~200 МБ за год по монете — только для разбора).
// 2) Запускает сам тренажёр (Trainer/replay.js) на той же монете и сроке.
// 3) Сравнивает прогнозы и их исходы: карта обязана дать РОВНО то же, что тренажёр.
// ============================================================================

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { runCoin, TRAINER_DIR } = require('../core/map1');

const args = process.argv.slice(2);
let months = 0;
const mi = args.indexOf('--months');
if (mi >= 0) { months = Math.max(1, parseInt(args[mi + 1], 10) || 1); args.splice(mi, 2); }
const dump = args.includes('--dump');
const sym = (args.filter(a => !a.startsWith('--'))[0] || '').toUpperCase();
if (!sym) { console.log('Запуск: node tools/map1_check.js <МОНЕТА> [--months N] [--dump]'); process.exit(1); }

const iso = x => new Date(x).toISOString().slice(0, 16).replace('T', ' ');
const r6 = x => (x == null || !isFinite(x)) ? null : +x.toPrecision(6);

function main() {
  // ---------- 1) карта ----------
  const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
  const dir = path.join(__dirname, '..', 'runs', `${stamp}_map1`);
  const file = path.join(dir, `${sym}.jsonl`);
  let fd = null;
  if (dump) {
    try { fs.mkdirSync(dir, { recursive: true }); fd = fs.openSync(file, 'w'); }
    catch (e) { throw new Error(`[Map1Check] Failed to create ${file}: ${e.message}`); }
  }
  const cnt = { rec: 0, ch4: { 'канал': 0, 'предполагаемый': 0, 'канала нет': 0 }, ch1: { 'канал': 0, 'предполагаемый': 0, 'канала нет': 0 }, br4: 0, br1: 0 };
  const seen4 = new Set();
  const t0 = Date.now();
  console.log(`[Map1Check] Тренажёр: ${TRAINER_DIR}`);
  const res = runCoin(sym, {
    months,
    onRecord: rec => {
      if (fd !== null) {
        try { fs.writeSync(fd, JSON.stringify(rec) + '\n'); }
        catch (e) { console.error(`[Map1Check] Failed to write record ${sym}: ${e.message}`); }
      }
      cnt.rec++;
      const c1 = rec.channels['1h']; if (c1) { cnt.ch1[c1.found]++; if (c1.broke) cnt.br1++; }
      const c4 = rec.channels['4h'];
      if (c4 && !seen4.has(c4.t)) { seen4.add(c4.t); cnt.ch4[c4.found]++; if (c4.broke) cnt.br4++; }
    },
  });
  if (fd !== null) fs.closeSync(fd);
  console.log(`[Map1Check] Карта ${sym}: ${iso(res.testFrom)} → ${iso(res.testTo)}, записей ${res.records} (${((Date.now() - t0) / 1000).toFixed(0)} с)`);
  console.log(`            пробоев ${res.breakouts} (показано ${res.shown}), отказов ${res.refusals}, исходов ${res.resolved}, фигур ${res.figures}`);
  const fmtC = o => `канал ${o['канал']}, предполагаемый ${o['предполагаемый']}, нет ${o['канала нет']}`;
  console.log(`            каналы 4H по свечам: ${fmtC(cnt.ch4)}; пробоев ${cnt.br4}`);
  console.log(`            каналы 1H по свечам: ${fmtC(cnt.ch1)}; пробоев ${cnt.br1}`);
  if (dump) console.log(`            записи (${(fs.statSync(file).size / 1048576).toFixed(1)} МБ): ${file}`);

  // ---------- 2) тренажёр ----------
  console.log(`[Map1Check] Запускаю тренажёр: node replay.js ${sym}${months ? ' --months ' + months : ''} ...`);
  const rp = spawnSync(process.execPath, ['replay.js', sym, ...(months ? ['--months', String(months)] : [])],
    { cwd: TRAINER_DIR, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (rp.status !== 0) throw new Error(`[Map1Check] Failed to run trainer replay.js ${sym}: ${rp.stderr || rp.error}`);
  const m = /Папка прогона:\s*(.+)/.exec(rp.stdout);
  if (!m) throw new Error(`[Map1Check] Не нашёл папку прогона тренажёра в выводе:\n${rp.stdout}`);
  const evFile = path.join(m[1].trim(), 'events.jsonl');
  let lines;
  try { lines = fs.readFileSync(evFile, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s)); }
  catch (e) { throw new Error(`[Map1Check] Failed to read ${evFile}: ${e.message}`); }

  // ---------- 3) сравнение ----------
  // те же поля и то же округление, что пишет replay.js
  const mine = res.fc.all.map(f => JSON.stringify({ t: iso(f.createdT), tf: f.tf, id: f.id, dir: f.dir, price: r6(f.price), target: r6(f.target.p),
    conf: +f.conf.toFixed(2), few: f.few, rel: f.rel, broken: r6(f.broken.lvl), behind: r6(f.behind.invalid) }));
  const theirs = lines.filter(e => e.type === 'прогноз').map(e => JSON.stringify({ t: e.time, tf: e.tf, id: e.id, dir: e.dir, price: e.price, target: e.target,
    conf: e.conf, few: e.few, rel: e.rel, broken: e.broken, behind: e.behind }));
  const mineOut = res.fc.all.filter(f => f.outcome).map(f => JSON.stringify({ id: f.id, outcome: f.outcome.type, hours: +f.outcome.hours.toFixed(1),
    mfePct: +f.mfePct.toFixed(2), maePct: +f.maePct.toFixed(2) }));
  const theirsOut = lines.filter(e => e.type === 'прогноз_итог').map(e => JSON.stringify({ id: e.id, outcome: e.outcome, hours: e.hours, mfePct: e.mfePct, maePct: e.maePct }));

  const diff = (a, b) => { const sb = new Set(b), sa = new Set(a); return { onlyA: a.filter(x => !sb.has(x)), onlyB: b.filter(x => !sa.has(x)) }; };
  const d1 = diff(mine, theirs), d2 = diff(mineOut.sort(), theirsOut.sort());
  console.log(`[Map1Check] Прогнозы: карта ${mine.length}, тренажёр ${theirs.length}; исходы: карта ${mineOut.length}, тренажёр ${theirsOut.length}`);
  const bad = d1.onlyA.length + d1.onlyB.length + d2.onlyA.length + d2.onlyB.length + (mine.length !== theirs.length ? 1 : 0);
  if (!bad) { console.log('[Map1Check] ИТОГ: СОВПАЛО — карта даёт ровно те же прогнозы и исходы, что тренажёр.'); return; }
  console.log('[Map1Check] ИТОГ: НЕ СОВПАЛО. Первые расхождения:');
  for (const x of d1.onlyA.slice(0, 5)) console.log('  только в карте:     ', x);
  for (const x of d1.onlyB.slice(0, 5)) console.log('  только в тренажёре: ', x);
  for (const x of d2.onlyA.slice(0, 5)) console.log('  исход только в карте:     ', x);
  for (const x of d2.onlyB.slice(0, 5)) console.log('  исход только в тренажёре: ', x);
  process.exitCode = 2;
}

try { main(); } catch (e) { console.error(e.message); process.exit(1); }
