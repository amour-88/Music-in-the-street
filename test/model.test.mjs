// Pruebas de model.js (números que llegan como texto, medianoche, copias de seguridad): node test/model.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { num, people, overnightEnd, normalizeRecord, countTotals } from '../js/model.js';

const at = (y, m, d, hh, mm = 0) => new Date(y, m - 1, d, hh, mm).getTime();

test('num y people con texto', () => {
  assert.equal(num('3'), 3);
  assert.equal(num('1,5'), 1.5);
  assert.equal(num(undefined), 0);
  assert.equal(num('abc'), 0);
  assert.equal(num(NaN), 0);
  assert.equal(people({ coins: '3', bills: '1' }), 4); // antes daba '31'
  assert.equal(people({ coins: 2 }), 2);
  assert.equal(people(null), 0);
});

test('overnightEnd: cruza la medianoche', () => {
  const start = at(2026, 12, 19, 23, 50);
  const sameDayEnd = at(2026, 12, 19, 0, 20);
  assert.equal(overnightEnd(start, sameDayEnd), at(2026, 12, 20, 0, 20));
  // Un error al teclear (fin un poco antes del inicio) no se convierte en 23 h de pase.
  assert.equal(overnightEnd(at(2026, 12, 19, 18, 30), at(2026, 12, 19, 18, 20)), at(2026, 12, 19, 18, 20));
  // Sin cambio si el fin ya es posterior o no hay fin.
  assert.equal(overnightEnd(start, start + 60000), start + 60000);
  assert.equal(overnightEnd(start, null), null);
  // Cambio de hora (último domingo de octubre en España): sigue siendo el día siguiente.
  assert.equal(overnightEnd(at(2026, 10, 24, 23, 0), at(2026, 10, 24, 1, 0)), at(2026, 10, 25, 1, 0));
});

test('normalizeRecord: copias con números en texto', () => {
  const p = normalizeRecord('passes', { id: 'a', coins: '3', bills: '', startedAt: '1766000000000', endedAt: null, position: '2' });
  assert.deepEqual([p.coins, p.bills, p.startedAt, p.endedAt, p.position], [3, 0, 1766000000000, null, 2]);
  const s = normalizeRecord('sessions', { id: 's', startedAt: '2026-12-19T18:00:00', endedAt: 1766170000000 });
  assert.equal(s.startedAt, new Date('2026-12-19T18:00:00').getTime());
  const c = normalizeRecord('counts', { id: 'c', units: { 200: '2', 50: 'x', 1: 0 }, manualTotalCents: '1234.4', manualHours: '1,5' });
  assert.deepEqual(c.units, { 200: 2 });
  assert.equal(c.manualTotalCents, 1234);
  assert.equal(c.manualHours, 1.5);
  assert.equal(countTotals(c).total, 400);
  const song = normalizeRecord('songs', { id: 'x', order: '4', versions: [{ id: 'v', durationSec: '198' }] });
  assert.equal(song.order, 4);
  assert.equal(song.versions[0].durationSec, 198);
  // Lo que no es de esos campos se queda igual.
  assert.deepEqual(normalizeRecord('kv', { key: 'prefs', value: { a: '1' } }), { key: 'prefs', value: { a: '1' } });
  const n = normalizeRecord('notes', { id: 'n', at: 5, text: '12' });
  assert.equal(n.text, '12');
});
