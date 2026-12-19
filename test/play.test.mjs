// Pruebas de la lógica pura del bloque Tocar: node test/play.test.mjs
import assert from 'node:assert/strict';
import {
  autoCloseAt, renumber, buildActivePass, passFromActive, tapActive, undoActive,
  songStats, sortSongs, distanceM, nearestPlace, leastRecentProposal,
} from '../js/session.js';
import { dayNumbers } from '../js/model.js';

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };
const MIN = 60000;

const song = { id: 's1', name: 'Caruso', order: 2, versions: [{ id: 'v1', name: 'original', durationSec: 273 }, { id: 'v2', name: 'piano', durationSec: 280 }], activeVersionId: 'v2' };

t('cierre automático: no cierra antes de tiempo', () => {
  const s = { id: 'a', startedAt: 0, endedAt: null };
  assert.equal(autoCloseAt(s, [{ startedAt: 0, endedAt: 10 * MIN }], { now: 50 * MIN, autoCloseMin: 45 }), null);
});
t('cierre automático: endedAt = fin del último pase', () => {
  const s = { id: 'a', startedAt: 0, endedAt: null };
  const passes = [{ startedAt: 0, endedAt: 4 * MIN }, { startedAt: 5 * MIN, endedAt: 9 * MIN }];
  assert.equal(autoCloseAt(s, passes, { now: 60 * MIN, autoCloseMin: 45 }), 9 * MIN);
});
t('cierre automático: sin pases, al inicio; con pase en marcha, nunca', () => {
  const s = { id: 'a', startedAt: 1000, endedAt: null };
  assert.equal(autoCloseAt(s, [], { now: 1000 + 46 * MIN, autoCloseMin: 45 }), 1000);
  assert.equal(autoCloseAt(s, [], { now: 1000 + 46 * MIN, autoCloseMin: 45, hasActive: true }), null);
  assert.equal(autoCloseAt({ ...s, endedAt: 5 }, [], { now: 1e12 }), null);
});

t('pase en marcha: versión activa, margen, posición y anterior', () => {
  const prev = [{ id: 'p1', songId: 'x', songName: 'My Way', startedAt: 10 }, { id: 'p0', songId: 'y', songName: 'Hotel California', startedAt: 5 }];
  const a = buildActivePass({ song, session: { id: 'S' }, sessionPasses: prev, marginSec: 20, origin: 'request', placeId: 'pl', now: 1000 });
  assert.equal(a.versionId, 'v2');
  assert.equal(a.durationSec, 280);
  assert.equal(a.endsAt, 1000 + 300 * 1000);
  assert.equal(a.position, 3);
  assert.equal(a.prevSongName, 'My Way');
  assert.equal(a.origin, 'request');
  assert.equal(a.placeId, 'pl');
  assert.equal(a.sessionId, 'S');
});
t('primer pase de la sesión: sin anterior', () => {
  const a = buildActivePass({ song, session: { id: 'S' }, now: 0 });
  assert.equal(a.position, 1);
  assert.equal(a.prevSongId, null);
});

t('toques, deshacer y guardado', () => {
  const a = buildActivePass({ song, session: { id: 'S' }, now: 0 });
  tapActive(a, 'coin'); tapActive(a, 'coin'); tapActive(a, 'bill');
  assert.deepEqual([a.coins, a.bills], [2, 1]);
  assert.equal(undoActive(a), 'bill');
  assert.deepEqual([a.coins, a.bills], [2, 0]);
  undoActive(a); undoActive(a);
  assert.equal(undoActive(a), null);
  assert.deepEqual([a.coins, a.bills], [0, 0]);
  const rec = passFromActive(a, a.endsAt + 99999);
  assert.equal(rec.endedAt, a.endsAt, 'no pasa de endsAt');
  assert.equal(rec.coins + rec.bills, 0, 'los de 0 personas también');
  assert.ok(!('log' in rec) && !('endsAt' in rec));
  for (const k of ['sessionId', 'songId', 'songName', 'versionId', 'versionName', 'durationSec', 'marginSec', 'startedAt', 'endedAt', 'coins', 'bills', 'origin', 'position', 'prevSongId', 'prevSongName', 'placeId', 'note']) {
    assert.ok(k in rec, 'falta ' + k);
  }
});

t('renumerar tras borrar', () => {
  const ps = [
    { id: 'a', songId: 'A', songName: 'A', startedAt: 1, position: 1, prevSongId: null, prevSongName: null },
    { id: 'c', songId: 'C', songName: 'C', startedAt: 3, position: 3, prevSongId: 'B', prevSongName: 'B' },
  ];
  const ch = renumber(ps);
  assert.equal(ch.length, 1);
  assert.deepEqual([ch[0].id, ch[0].position, ch[0].prevSongId], ['c', 2, 'A']);
});

t('estadísticas y orden por lo que llevo más sin tocar', () => {
  const songs = [{ id: 'A', order: 0 }, { id: 'B', order: 1 }, { id: 'C', order: 2 }, { id: 'D', order: 3 }];
  const st = songStats([{ songId: 'A', startedAt: 10 }, { songId: 'A', startedAt: 30 }, { songId: 'C', startedAt: 20 }]);
  assert.deepEqual(st.get('A'), { count: 2, last: 30 });
  assert.deepEqual(sortSongs(songs, st, false).map((s) => s.id), ['A', 'B', 'C', 'D']);
  assert.deepEqual(sortSongs(songs, st, true).map((s) => s.id), ['B', 'D', 'C', 'A']);
});

t('numeración por día', () => {
  const d1 = new Date(2026, 11, 17, 12).getTime(); const d2 = new Date(2026, 11, 18, 12).getTime();
  const m = dayNumbers([{ id: 'x', startedAt: d1 + 5 }, { id: 'y', startedAt: d1 }, { id: 'z', startedAt: d2 }]);
  assert.deepEqual([m.get('y'), m.get('x'), m.get('z')], [1, 2, 1]);
});

t('GPS: distancia y sitio cercano a menos de 300 m', () => {
  const d = distanceM(43.3614, -5.8494, 43.3614, -5.8457); // ~300 m en Oviedo
  assert.ok(d > 280 && d < 320, String(d));
  const places = [{ id: 'jirafa', lat: 43.3620, lng: -5.8470 }, { id: 'lejos', lat: 43.40, lng: -5.80 }, { id: 'sin', lat: null, lng: null }];
  assert.equal(nearestPlace(places, 43.3621, -5.8471).place.id, 'jirafa');
  assert.equal(nearestPlace(places, 43.30, -5.90), null);
});


t('filtro "lo que llevo más sin tocar" con el automático', () => {
  const songs = [
    { id: 'O', order: 0, isOpener: true }, { id: 'A', order: 1 }, { id: 'B', order: 2 },
    { id: 'C', order: 3 }, { id: 'F', order: 4, isCloser: true }, { id: 'X', order: 5, archived: true },
  ];
  // Sin pases: manda la apertura
  assert.equal(leastRecentProposal('O', { songs, sessionPasses: [] }), 'O');
  // Con pases: la que más llevo sin tocar (no tocadas primero, en su orden), nunca la de final ni archivadas
  const pp = [{ songId: 'O', startedAt: 1 }, { songId: 'A', startedAt: 2 }];
  assert.equal(leastRecentProposal('C', { songs, sessionPasses: pp }), 'B');
  assert.equal(leastRecentProposal('C', { songs, sessionPasses: pp, excluded: ['B'] }), 'C');
  assert.equal(leastRecentProposal('C', { songs, sessionPasses: pp, skip: ['B', 'C'] }), 'O');
  // En el cierre (propone una de final) se respeta la de final
  assert.equal(leastRecentProposal('F', { songs, sessionPasses: pp }), 'F');
  // Con el primer pase aún sonando (sin pases guardados) ya cuenta
  assert.equal(leastRecentProposal('C', { songs, sessionPasses: [{ songId: 'O', startedAt: 1 }], hasActive: true }), 'A');
  assert.equal(leastRecentProposal(null, { songs, sessionPasses: pp }), null);
  // Apertura fuera de en medio: no la elige; las de cierre en medio: sí; "nunca" va en excluded
  const pp2 = [{ songId: 'A', startedAt: 2 }];
  assert.equal(leastRecentProposal('C', { songs, sessionPasses: pp2 }), 'O');
  assert.equal(leastRecentProposal('C', { songs, sessionPasses: pp2, auto: { openerInMiddle: false } }), 'B');
  const all = [{ songId: 'O', startedAt: 1 }, { songId: 'A', startedAt: 2 }, { songId: 'B', startedAt: 3 }, { songId: 'C', startedAt: 4 }];
  assert.equal(leastRecentProposal('A', { songs, sessionPasses: all, auto: { closersInMiddle: true } }), 'F');
  assert.equal(leastRecentProposal('F', { songs, sessionPasses: pp, auto: { closersInMiddle: true } }), 'B');
  assert.equal(leastRecentProposal('F', { songs, sessionPasses: pp, auto: { closersInMiddle: true }, closing: true }), 'F');
});

console.log(n + ' pruebas bien');
