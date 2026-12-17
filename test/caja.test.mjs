// Pruebas de la lógica pura de Caja y calendario: node --test test/caja.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

// ui.js toca window al cargarse: lo simulamos.
globalThis.window ??= { addEventListener() {} };
const C = await import('../js/calendar.js');
const { dayKey } = await import('../js/model.js');

const H = 3600000;
const at = (y, m, d, hh, mm = 0) => new Date(y, m - 1, d, hh, mm).getTime();

test('parseEuroToCents', () => {
  assert.equal(C.parseEuroToCents('48,30'), 4830);
  assert.equal(C.parseEuroToCents('48.30'), 4830);
  assert.equal(C.parseEuroToCents('1.234,50 €'), 123450);
  assert.equal(C.parseEuroToCents('1.234'), 123400);
  assert.equal(C.parseEuroToCents('12'), 1200);
  assert.equal(C.parseEuroToCents('0,1'), 10);
  assert.equal(C.parseEuroToCents(''), null);
  assert.equal(C.parseEuroToCents('abc'), null);
});

test('parseHours', () => {
  assert.equal(C.parseHours('1,5'), 1.5);
  assert.equal(C.parseHours('1:30'), 1.5);
  assert.equal(C.parseHours('90m'), 1.5);
  assert.equal(C.parseHours('2'), 2);
  assert.equal(C.parseHours(''), null);
  assert.equal(C.parseHours('x'), null);
});

test('countRates con sesión: €/h, €/persona, €/pase', () => {
  const s = { id: 's', startedAt: at(2026, 12, 17, 12), endedAt: at(2026, 12, 17, 13, 30), slot: 'mañana' };
  const passes = [{ coins: 3, bills: 1 }, { coins: 4, bills: 0 }, { coins: 0, bills: 0 }];
  const count = { units: { 2000: 1, 200: 5, 50: 4 } }; // 20 + 10 + 2 = 32 €
  const r = C.countRates(count, s, passes);
  assert.equal(r.total, 3200);
  assert.equal(r.perHour, Math.round(3200 / 1.5));
  assert.equal(r.people, 8);
  assert.equal(r.perPerson, 400);
  assert.equal(r.perPass, Math.round(3200 / 3));
  assert.equal(r.bills, 1);
});

test('countRates sin sesión usa manualHours y total manual', () => {
  const r = C.countRates({ units: {}, manualTotalCents: 5000, manualHours: 2 }, null, []);
  assert.equal(r.total, 5000);
  assert.equal(r.perHour, 2500);
  assert.equal(r.perPerson, null);
  assert.equal(r.perPass, null);
});

test('aggregateDays y summarize: horas del mes y media €/h', () => {
  const s1 = { id: 's1', startedAt: at(2026, 12, 1, 12), endedAt: at(2026, 12, 1, 14), slot: 'mañana' };
  const s2 = { id: 's2', startedAt: at(2026, 12, 1, 18), endedAt: at(2026, 12, 1, 19), slot: 'tarde' };
  const s3 = { id: 's3', startedAt: at(2026, 12, 2, 12), endedAt: at(2026, 12, 2, 13), slot: 'mañana' }; // sin recuento
  const counts = [
    { date: '2026-12-01', sessionId: 's1', units: { 1000: 3 } },                 // 30 €
    { date: '2026-12-01', sessionId: 's2', units: { 500: 2 } },                  // 10 €
    { date: '2026-12-05', sessionId: null, manualHours: 1.5, units: {}, manualTotalCents: 4500 },
    { date: '2026-11-30', sessionId: null, manualHours: 1, units: { 100: 7 } },  // otro mes
  ];
  const days = C.aggregateDays(counts, [s1, s2, s3]);
  const d1 = days.get('2026-12-01');
  assert.equal(d1.cents, 4000);
  assert.equal(d1.hoursMs, 3 * H);
  assert.equal(d1.missingCount, false);
  assert.equal(days.get('2026-12-02').missingCount, true);
  assert.equal(days.get('2026-12-05').hoursMs, 1.5 * H);

  const sum = C.summarize(C.daysOfMonth(days, 2026, 11));
  assert.equal(sum.cents, 8500);
  assert.equal(sum.played, 3);
  assert.equal(sum.hoursMs, 5.5 * H);
  // €/h solo con días que tienen dinero y horas: 85 € / 4,5 h
  assert.equal(sum.perHour, Math.round(8500 / 4.5));
});

test('aggregateDays: recuento sin sesión quita la marca de "sin recuento"', () => {
  const s = { id: 'x', startedAt: at(2026, 3, 3, 12), endedAt: at(2026, 3, 3, 13) };
  const days = C.aggregateDays([{ date: dayKey(s.startedAt), sessionId: null, units: { 200: 1 } }], [s]);
  assert.equal(days.get('2026-03-03').missingCount, false);
  assert.equal(days.get('2026-03-03').hoursMs, 1 * H);
});

test('monthGrid empieza en lunes', () => {
  const g = C.monthGrid(2026, 11); // diciembre 2026: el 1 es martes
  assert.deepEqual(g[0].slice(0, 3), [null, 1, 2]);
  assert.ok(g.every((w) => w.length === 7));
  assert.equal(g.flat().filter(Boolean).length, 31);
  const f = C.monthGrid(2027, 1); // febrero 2027: el 1 es lunes
  assert.equal(f[0][0], 1);
  assert.equal(f.length, 4);
});

test('heatScale por cuantiles', () => {
  const lv = C.heatScale([0, 1000, 2000, 3000, 4000, 5000]);
  assert.equal(lv(0), 0);
  assert.equal(lv(1000), 1);
  assert.equal(lv(5000), 4);
  assert.ok(lv(3000) >= 2 && lv(3000) <= 3);
  assert.equal(C.heatScale([700])(700), 4);
  assert.equal(C.heatScale([])(700), 0);
  const same = C.heatScale([500, 500, 500]);
  assert.equal(same(500), 1);
});

test('songSummary ordena por media de personas por pase', () => {
  const list = C.songSummary([
    { songId: 'a', songName: 'Caruso', coins: 2, bills: 0 },
    { songId: 'a', songName: 'Caruso', coins: 4, bills: 1 },
    { songId: 'b', songName: 'My Way', coins: 6, bills: 0 },
    { songId: 'c', songName: 'Hotel California', coins: 1, bills: 0 },
  ]);
  assert.deepEqual(list.map((s) => s.name), ['My Way', 'Caruso', 'Hotel California']);
  assert.equal(list[1].times, 2);
  assert.equal(list[1].avg, 3.5);
  assert.equal(list[1].bills, 1);
});
