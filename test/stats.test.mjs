// Prueba de los cálculos de estadísticas y de las hojas del Excel.
// Ejecutar: node app/test/stats.test.mjs
import { computeStats, filterData, periodRange, ratio, hourSplit, weekKey, monthKey } from '../js/stats.js';
import { buildExcelSheets, validateBackup, buildBackup, decodeValue, excelFileName } from '../js/export.js';

let fails = 0; let checks = 0;
function ok(cond, msg) { checks++; if (!cond) { fails++; console.log('FALLO: ' + msg); } }
const near = (a, b, eps = 1e-6) => a != null && b != null && Math.abs(a - b) < eps;

const T = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime(); // diciembre 2026
const HOUR = 3600000;

const places = [
  { id: 'ov', name: 'Oviedo', parentId: null, level: 1 },
  { id: 'pel', name: 'Calle Pelayo', parentId: 'ov', level: 2 },
  { id: 'jir', name: 'junto a la jirafa', parentId: 'pel', level: 3 },
  { id: 'est', name: 'junto a la estatua', parentId: 'pel', level: 3 },
  { id: 'cam', name: 'Campoamor', parentId: 'ov', level: 2 },
];
const songs = [
  { id: 'a', name: 'Aranjuez', order: 0 },
  { id: 'b', name: 'My Way', order: 1 },
];
// Sesión 1: lunes 14 dic 12:00-14:00 en la jirafa, 50 € contados
// Sesión 2: jueves 17 dic 18:00-19:00 en la estatua, sin caja
const sessions = [
  { id: 'S1', startedAt: T(14, 12), endedAt: T(14, 14), slot: 'mañana', placeId: 'jir' },
  { id: 'S2', startedAt: T(17, 18), endedAt: T(17, 19), slot: 'tarde', placeId: 'est' },
];
let n = 0;
const P = (sessionId, songId, start, coins, bills, extra = {}) => ({
  id: 'p' + (++n), sessionId, songId, songName: songs.find((s) => s.id === songId).name,
  versionId: extra.versionId || 'v1', versionName: extra.versionName || 'original', durationSec: extra.durationSec ?? 198,
  marginSec: 20, startedAt: start, endedAt: start + 220000, coins, bills, origin: extra.origin || 'auto',
  position: extra.position || 1, placeId: extra.placeId || (sessionId === 'S1' ? 'jir' : 'est'), note: extra.note || '',
});
const passes = [
  P('S1', 'a', T(14, 12, 0), 4, 0, { position: 1 }),
  P('S1', 'b', T(14, 12, 30), 2, 1, { position: 2, origin: 'manual' }),
  P('S1', 'a', T(14, 13, 10), 0, 0, { position: 3, versionId: 'v2', versionName: 'piano', durationSec: 210 }),
  P('S2', 'b', T(17, 18, 5), 3, 0, { position: 1, origin: 'request' }),
  P('S2', 'b', T(17, 18, 40), 1, 1, { position: 2 }),
];
const counts = [
  { id: 'c1', date: '2026-12-14', sessionId: 'S1', units: { 2000: 1, 1000: 1, 200: 10 }, createdAt: T(14, 20) }, // 50 €
  { id: 'c2', date: '2026-12-10', sessionId: null, slot: 'mañana', manualHours: 2, manualTotalCents: 3000, units: {}, createdAt: T(10, 20) }, // 30 € en 2 h (hoja de papel)
];
const notes = [
  { id: 'n1', at: T(17, 18, 20), sessionId: 'S2', placeId: 'est', text: 'llovió un poco', tags: ['lluvia'] },
];
const data = { songs, passes, sessions, counts, notes, places, prefs: {}, now: T(17, 20) };

const s = computeStats(data);

// Totales
ok(s.totals.passes === 5, 'pases totales');
ok(s.totals.people === 12, 'personas totales: ' + s.totals.people);
ok(near(s.totals.ppp, 12 / 5), 'personas por pase total');
ok(s.totals.bills === 2, 'billetes totales');
ok(near(s.totals.hours, 5), 'horas tocadas: sesiones (2 + 1) + 2 h del día de papel, igual que el calendario');
ok(near(s.totals.pph, 4), 'personas por hora (12 / 3)');
ok(s.totals.euros === 8000, 'ganado: 50 + 30 €');
ok(near(s.totals.eph, 8000 / 4), '€/h: solo sesiones con caja + días de papel (80 € / 4 h)');

// Canciones
const A = s.songs.find((r) => r.key === 'a'); const B = s.songs.find((r) => r.key === 'b');
ok(A.passes === 2 && A.people === 4 && near(A.ppp, 2), 'Aranjuez: 2 pases, 4 personas, 2 por pase');
ok(B.passes === 3 && B.people === 8 && near(B.ppp, 8 / 3), 'My Way: 3 pases, 8 personas');
ok(near(B.bpp, 2 / 3) && near(B.billShare, 2 / 8), 'My Way: billetes por pase y % de billetes');
ok(s.songs[0].key === 'b', 'canciones ordenadas por personas por pase');
ok(A.versions.length === 2, 'Aranjuez con dos versiones separadas');
const orig = A.versions.find((v) => v.label === 'original'); const piano = A.versions.find((v) => v.label === 'piano');
ok(near(orig.ppp, 4) && near(piano.ppp, 0) && piano.durationSec === 210, 'versiones sin mezclar medias');
ok(A.billShare === 0 && near(A.bpp, 0), 'Aranjuez sin billetes: 0 y no NaN');

// Día de la semana
const lunes = s.weekday.find((r) => r.label === 'lunes'); const jueves = s.weekday.find((r) => r.label === 'jueves');
ok(lunes && near(lunes.ppp, 7 / 3) && near(lunes.pph, 3.5) && near(lunes.eph, 2500), 'lunes: ppp, pers/h y €/h');
// jueves: la sesión 2 (sin caja) y el día de papel del jueves 10 (30 € en 2 h)
ok(jueves && near(jueves.pph, 5) && near(jueves.eph, 1500) && jueves.euros === 3000, 'jueves: pers/h de la sesión, €/h solo del día de papel');
ok(!s.weekday.some((r) => r.key === 2), 'miércoles sin datos no aparece');

// Franja
const man = s.slot.find((r) => r.key === 'mañana'); const tar = s.slot.find((r) => r.key === 'tarde');
ok(near(man.ppp, 7 / 3) && near(man.eph, 8000 / 4), 'mañana: incluye el día de papel en €/h');
ok(near(tar.bpp, 0.5), 'tarde: billetes por pase');

// Hora
const h12 = s.hour.find((r) => r.key === 12); const h13 = s.hour.find((r) => r.key === 13);
ok(h12.passes === 2 && near(h12.hours, 1) && near(h12.pph, 7), 'hora 12: 2 pases, 1 h, 7 pers/h');
ok(h13.passes === 1 && near(h13.eph, 2500), 'hora 13: €/h repartido');

// Sitios
ok(s.places[1].length === 1 && near(s.places[1][0].ppp, 12 / 5), 'ciudad: Oviedo');
const jir = s.places[3].find((r) => r.key === 'jir'); const est = s.places[3].find((r) => r.key === 'est');
ok(jir && near(jir.ppp, 7 / 3) && near(jir.eph, 2500) && jir.label.includes('jirafa') && jir.label.includes('Pelayo'), 'punto: jirafa con su ruta');
ok(est && near(est.pph, 5) && est.eph === null, 'punto: estatua sin caja');

// Sesiones
const s1 = s.sessions.find((r) => r.id === 'S1');
ok(s1.people === 7 && s1.euros === 5000 && near(s1.eph, 2500) && near(s1.hours, 2), 'sesión 1: personas, euros y €/h');
ok(s.sessions[0].id === 'S2', 'sesiones: la más reciente primero');

// Etiquetas
ok(s.tags.length === 1 && s.tags[0].key === 'lluvia', 'etiqueta lluvia');
ok(near(s.tags[0].with.ppp, 2.5) && near(s.tags[0].without.ppp, 7 / 3), 'lluvia frente a las demás');

// Posición y origen
ok(near(s.position.find((r) => r.key === 1).ppp, 3.5), 'posición 1.ª');
ok(s.origin.map((r) => r.key).join() === 'auto,manual,request', 'origen');
ok(near(s.origin.find((r) => r.key === 'request').ppp, 3), 'petición');

// Semanas y meses
ok(s.month.length === 1 && s.month[0].euros === 8000 && s.month[0].label === 'diciembre 2026', 'mes');
ok(s.week.length === 2, 'dos semanas: ' + s.week.map((w) => w.key));
ok(weekKey(T(17, 12)) === '2026-12-14' && weekKey(T(14, 0)) === '2026-12-14' && weekKey(T(13, 23)) === '2026-12-07', 'semana empieza en lunes');
ok(monthKey(T(17, 12)) === '2026-12', 'clave de mes');

// Divisiones por cero y datos vacíos
const empty = computeStats({ songs: [], passes: [], sessions: [], counts: [], notes: [], places: [] });
ok(empty.totals.ppp === null && empty.totals.eph === null && empty.totals.pph === null, 'sin datos: medias vacías, sin NaN');
ok(ratio(1, 0) === null && ratio(0, 5) === 0 && ratio(NaN, 2) === null, 'ratio');
const openOnly = computeStats({ sessions: [{ id: 'X', startedAt: T(17, 12), endedAt: null, slot: 'mañana' }], passes: [], counts: [], notes: [], places: [], songs: [], now: T(17, 12) });
ok(openOnly.totals.pph === null, 'sesión recién abierta (0 min): pers/h vacío');

// Reparto por horas
const hs = hourSplit(T(14, 12, 30), T(14, 14, 0));
ok(hs.length === 2 && near(hs[0][1], 1 / 3) && near(hs[1][1], 2 / 3), 'reparto por horas');

// Periodos y filtro
const now = T(17, 12);
ok(JSON.stringify(periodRange('mes', now)) === '{"from":"2026-12-01","to":"2026-12-31"}', 'este mes');
ok(JSON.stringify(periodRange('mes-pasado', now)) === '{"from":"2026-11-01","to":"2026-11-30"}', 'mes pasado');
ok(periodRange('30', now).from === '2026-11-18', 'últimos 30 días');
ok(periodRange('todo', now).from === null, 'todo');
ok(periodRange('custom', now, { from: '2026-12-20', to: '2026-12-01' }).from === '2026-12-01', 'personalizado al revés se corrige');
const f = filterData(data, { from: '2026-12-15', to: '2026-12-31' });
ok(f.passes.length === 2 && f.sessions.length === 1 && f.counts.length === 0 && f.notes.length === 1, 'filtro por fechas');
const f2 = filterData(data, { from: '2026-12-10', to: '2026-12-14' });
ok(f2.counts.length === 2, 'filtro: caja enlazada y de papel');

// Hojas del Excel
const sheets = buildExcelSheets({ ...data }, { now: T(17, 20) });
ok(sheets.map((x) => x.name).join() === 'Pases,Sesiones,Notas,Caja', 'cuatro hojas');
ok(sheets[0].rows[0].length === 18 && sheets[0].rows.length === 6, 'Pases: 18 columnas y una fila por pase');
ok(sheets[0].rows[0].join('|') === 'Número|Fecha|Hora inicio|Hora fin|Canción|Versión del acompañamiento|Duración|Origen|Personas|Monedas|Billetes|Posición en la sesión|Canción anterior|Sesión|Ciudad|Calle|Punto|Nota', 'cabecera de Pases');
ok(sheets[0].rows[1][0] === 1 && sheets[0].rows[4][0] === 1 && sheets[0].rows[5][0] === 2, 'numeración por día');
ok(sheets[0].rows[1][14] === 'Oviedo' && sheets[0].rows[1][16] === 'junto a la jirafa', 'ciudad y punto');
ok(sheets[0].rows[2][7] === 'elegida' && sheets[0].rows[4][7] === 'petición', 'origen en texto');
ok(sheets[1].rows[0].join('|') === 'Fecha|Franja|Inicio|Fin|Duración|Ciudad|Calle|Punto|Pases|Personas|Total €|Etiquetas', 'cabecera de Sesiones');
ok(sheets[1].rows[1][10].v === 5000 && sheets[1].rows[2][11] === 'lluvia', 'sesión con caja y etiquetas');
ok(sheets[2].rows[0].join('|') === 'Fecha|Hora|Sesión|Sitio|Etiquetas|Texto', 'cabecera de Notas');
ok(sheets[3].rows[0].length === 17 && sheets[3].rows[0][2] === '50 €' && sheets[3].rows[0][13] === '0,01 €', 'Caja: columna por billete y moneda');
const papel = sheets[3].rows.find((r) => String(r[1]).startsWith('sin sesión'));
ok(papel && papel[16].v === 3000 && papel[1].includes('2 h'), 'caja de papel: total y horas');
ok(excelFileName({}, T(17, 12)) === 'calle-2026-12-17.xlsx', 'nombre del Excel');

// Copia de seguridad
const photo = new Blob([new Uint8Array([1, 2, 3, 250])], { type: 'image/jpeg' });
const all = { songs, passes, sessions, places, notes, counts: [{ ...counts[0], photo }], kv: [{ key: 'prefs', value: { theme: 'light' } }] };
const backup = JSON.parse(JSON.stringify(await buildBackup(all, T(17, 12))));
ok(validateBackup(backup).ok, 'copia válida');
ok(backup.stores.counts[0].photo.$blob.type === 'image/jpeg', 'foto con su tipo');
const back = decodeValue(backup.stores.counts);
ok(back[0].photo instanceof Blob && back[0].photo.type === 'image/jpeg', 'la foto vuelve a ser Blob');
const bytes = new Uint8Array(await back[0].photo.arrayBuffer());
ok(bytes.join() === '1,2,3,250', 'la foto vuelve igual');
ok(!validateBackup({ app: 'otra' }).ok && !validateBackup(null).ok, 'rechaza archivos ajenos');
ok(!validateBackup({ app: 'calle', format: 1, stores: { songs: [{ name: 'sin id' }] } }).ok, 'rechaza registros sin id');

// Sesión de 8 s con caja: nada de miles de €/h
const corta = { id: 'K', startedAt: T(20, 12), endedAt: T(20, 12) + 8000, slot: 'mañana', placeId: null };
const sk = computeStats({ songs, passes: [], sessions: [corta], counts: [{ id: 'ck', date: '2026-12-20', sessionId: 'K', units: { 1000: 1 } }], notes: [], places, prefs: {}, now: T(20, 13) });
ok(sk.totals.eph === null && sk.sessions[0].eph === null, 'sesión de 8 s: €/h vacío');
const { rate, playedMs, MIN_RATE_MS } = await import('../js/model.js');
ok(rate(100, MIN_RATE_MS - 1) === null && rate(100, 3600000) === 100, 'model.rate: mínimo 15 min');
ok(playedMs([{ id: 'a', startedAt: 0, endedAt: 3600000 }], [{ sessionId: null, manualHours: 2 }, { sessionId: 'a', manualHours: 5 }]) === 3 * 3600000, 'model.playedMs: sesiones + horas a mano sin sesión');

console.log(`${checks - fails}/${checks} comprobaciones correctas`);
if (fails) process.exit(1);
