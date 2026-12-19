// Prueba del modo automático (chooseNext, lógica pura).
// Ejecutar: node app/test/auto.test.mjs
import { chooseNext, closingState, closingSessionId } from '../js/auto.js';

let fails = 0; let checks = 0;
function ok(cond, msg) { checks++; if (!cond) { fails++; console.log('FALLO: ' + msg); } }

function rngSeed(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = ['Hotel California', 'Aranjuez', 'Caruso', 'Bohemian', 'Fly Me', 'My Way', "Can't Help", 'Somewhere', 'Wonderful'];
const songs = NAMES.map((name, i) => ({
  id: 's' + i, name, order: i, versions: [], isOpener: i === 1, isCloser: i === 7 || i === 8, archived: false,
}));
const MIDDLE = songs.filter((s) => !s.isCloser).map((s) => s.id);
const NOW = new Date(2026, 11, 17, 12, 30).getTime();
const basePrefs = { auto: { minRepeatMin: 0, weightByResults: false, excluded: { date: null, songIds: [] }, orders: [], activeOrderId: null }, usualSlots: [] };

let t0 = NOW - 3 * 3600000;
const pass = (songId, origin = 'auto') => ({ songId, origin, startedAt: (t0 += 240000) });

// 1. Apertura primero
ok(chooseNext({ songs, sessionPasses: [], prefs: basePrefs, now: NOW, rng: rngSeed(1) }) === 's1', 'la primera es la de apertura');

// 2. Ciclo sin repetir, sin cierre, nunca dos seguidas, en varios órdenes
for (const seed of [1, 2, 3, 4, 5]) {
  const rng = rngSeed(seed);
  const played = [];
  for (let i = 0; i < 21; i++) {
    const id = chooseNext({ songs, sessionPasses: played, prefs: basePrefs, now: NOW, rng });
    ok(id != null, 'siempre propone algo');
    played.push(pass(id));
  }
  const ids = played.map((p) => p.songId);
  ok(ids[0] === 's1', 'semilla ' + seed + ': empieza por la apertura');
  ok(!ids.includes('s7') && !ids.includes('s8'), 'semilla ' + seed + ': las de cierre no salen en medio');
  // los 7 primeros son las 7 de en medio, sin repetir; y así cada bloque de 7
  for (let b = 0; b < 3; b++) {
    const block = ids.slice(b * 7, b * 7 + 7);
    ok(new Set(block).size === 7 && block.every((x) => MIDDLE.includes(x)), `semilla ${seed}: ciclo ${b + 1} completo sin repetir (${block.join(',')})`);
  }
  for (let i = 1; i < ids.length; i++) ok(ids[i] !== ids[i - 1], 'nunca la misma que la anterior');
}
// Orden variado: dos semillas dan órdenes distintos
{
  const run = (seed) => { const rng = rngSeed(seed); const pl = []; for (let i = 0; i < 7; i++) pl.push(pass(chooseNext({ songs, sessionPasses: pl, prefs: basePrefs, now: NOW, rng }))); return pl.map((p) => p.songId).join(); };
  ok(run(11) !== run(12) || run(13) !== run(11), 'el orden varía con el azar');
}

// 3. Cierre: las de cierre que faltan, en orden
{
  const played = [pass('s1'), pass('s0'), pass('s3')];
  ok(chooseNext({ songs, sessionPasses: played, prefs: basePrefs, now: NOW, closing: true, rng: rngSeed(2) }) === 's7', 'cierre: primero Somewhere');
  played.push(pass('s7'));
  ok(chooseNext({ songs, sessionPasses: played, prefs: basePrefs, now: NOW, closing: true, rng: rngSeed(2) }) === 's8', 'cierre: luego Wonderful');
  // una petición en medio del cierre no lo rompe
  played.push(pass('s3', 'request'));
  ok(chooseNext({ songs, sessionPasses: played, prefs: basePrefs, now: NOW, closing: true, rng: rngSeed(2) }) === 's8', 'cierre: tras una petición sigue con la que falta');
  played.push(pass('s8'));
  const after = chooseNext({ songs, sessionPasses: played, prefs: basePrefs, now: NOW, closing: true, rng: rngSeed(2) });
  ok(after && !['s7', 's8'].includes(after), 'cierre terminado: vuelve a las de en medio');
  // saltar una de cierre propone la otra
  const p2 = [pass('s1'), pass('s0')];
  ok(chooseNext({ songs, sessionPasses: p2, prefs: basePrefs, now: NOW, closing: true, skip: ['s7'], rng: rngSeed(2) }) === 's8', 'cierre: saltar Somewhere propone Wonderful');
}

// 4. Cierre por la hora (franja habitual)
{
  const prefs = { ...basePrefs, usualSlots: [{ name: 'Mañana', from: '12:00', to: '14:00' }], auto: { ...basePrefs.auto, closeWindowMin: 10 } };
  const at = (h, m) => new Date(2026, 11, 17, h, m).getTime();
  ok(!closingState({ prefs, now: at(13, 40) }), '13:40 no es cierre');
  ok(!!closingState({ prefs, now: at(13, 52) }), '13:52 es cierre');
  ok(!!closingState({ prefs, now: at(14, 20) }), '14:20 (pasada la franja) sigue en cierre');
  ok(!closingState({ prefs, now: at(16, 0) }), '16:00 no es cierre');
  ok(closingState({ prefs, now: at(12, 30), sessionId: 'x', autoClosing: 'x' }) === true, 'cierre pedido a mano');
  ok(!closingState({ prefs, now: at(12, 30), sessionId: 'x', autoClosing: 'y' }), 'cierre de otra sesión no cuenta');
  const cl = closingState({ prefs, now: at(13, 52) });
  const played = [{ songId: 's1', origin: 'auto', startedAt: at(12, 0) }, { songId: 's7', origin: 'request', startedAt: at(12, 30) }, { songId: 's2', origin: 'auto', startedAt: at(13, 45) }];
  ok(chooseNext({ songs, sessionPasses: played, prefs, now: at(13, 52), closing: cl, rng: rngSeed(3) }) === 's7', 'cierre por hora: Somewhere aunque se pidiera antes');
  played.push({ songId: 's7', origin: 'auto', startedAt: at(13, 52) }, { songId: 's8', origin: 'auto', startedAt: at(13, 56) }, { songId: 's3', origin: 'auto', startedAt: at(14, 0) });
  const nx = chooseNext({ songs, sessionPasses: played, prefs, now: at(14, 4), closing: closingState({ prefs, now: at(14, 4) }), rng: rngSeed(3) });
  ok(nx && !['s7', 's8'].includes(nx), 'cierre por hora hecho: no vuelve a repetir el cierre');
}

// 5. Excluidas hoy (y las de otro día no cuentan)
{
  const today = '2026-12-17';
  const prefs = { ...basePrefs, auto: { ...basePrefs.auto, excluded: { date: today, songIds: ['s1', 's2', 's5'] } } };
  const rng = rngSeed(4);
  const played = [];
  for (let i = 0; i < 12; i++) played.push(pass(chooseNext({ songs, sessionPasses: played, prefs, now: NOW, rng })));
  ok(played.every((p) => !['s1', 's2', 's5'].includes(p.songId)), 'excluidas hoy no salen (ni la apertura)');
  const old = { ...basePrefs, auto: { ...basePrefs.auto, excluded: { date: '2026-12-16', songIds: ['s1'] } } };
  ok(chooseNext({ songs, sessionPasses: [], prefs: old, now: NOW, rng }) === 's1', 'las excluidas de ayer vuelven');
}

// 6. Saltar
{
  const played = [pass('s1')];
  const first = chooseNext({ songs, sessionPasses: played, prefs: basePrefs, now: NOW, rng: rngSeed(5) });
  const skip = [first];
  const second = chooseNext({ songs, sessionPasses: played, prefs: basePrefs, now: NOW, skip, rng: rngSeed(5) });
  ok(second !== first && second != null, 'saltar propone otra');
  skip.push(second);
  const third = chooseNext({ songs, sessionPasses: played, prefs: basePrefs, now: NOW, skip, rng: rngSeed(5) });
  ok(!skip.includes(third), 'saltar dos veces propone una tercera');
  ok(chooseNext({ songs, sessionPasses: [], prefs: basePrefs, now: NOW, skip: ['s1'], rng: rngSeed(5) }) !== 's1', 'saltar la apertura propone otra');
  // saltarlas todas: no se queda sin propuesta
  const all = MIDDLE.filter((id) => id !== 's1');
  ok(chooseNext({ songs, sessionPasses: played, prefs: basePrefs, now: NOW, skip: all, rng: rngSeed(5) }) != null, 'saltarlas todas sigue proponiendo');
}

// 7. Petición en medio: cuenta como tocada
{
  const rng = rngSeed(6);
  const played = [pass('s1'), pass('s3', 'request')];
  for (let i = 0; i < 5; i++) played.push(pass(chooseNext({ songs, sessionPasses: played, prefs: basePrefs, now: NOW, rng })));
  const ids = played.map((p) => p.songId);
  ok(ids.filter((x) => x === 's3').length === 1, 'tras pedir Bohemian no la propone hasta acabar el ciclo');
  ok(new Set(ids).size === 7, 'el ciclo se completa con la petición dentro');
}

// 8. Tiempo mínimo sin repetir
{
  const prefs = { ...basePrefs, auto: { ...basePrefs.auto, minRepeatMin: 30 } };
  const at = (m) => NOW - m * 60000;
  const played = [{ songId: 's0', origin: 'auto', startedAt: at(60) }, { songId: 's1', origin: 'auto', startedAt: at(5) }];
  const seen = new Set();
  for (let seed = 1; seed < 60; seed++) seen.add(chooseNext({ songs, sessionPasses: played, prefs, now: NOW, rng: rngSeed(seed) }));
  ok(seen.has('s0'), 'pasado el tiempo mínimo, puede repetir antes de acabar el ciclo');
  ok(!seen.has('s1'), 'no repite la anterior');
}

// 9. Lista propia
{
  const prefs = { ...basePrefs, auto: { ...basePrefs.auto, orders: [{ id: 'o1', name: 'Mía', songIds: ['s1', 's5', 's0', 's2'] }], activeOrderId: 'o1' } };
  const played = [];
  const seq = [];
  for (let i = 0; i < 9; i++) { const id = chooseNext({ songs, sessionPasses: played, prefs, now: NOW, rng: rngSeed(i) }); seq.push(id); played.push(pass(id)); }
  ok(seq.join() === 's1,s5,s0,s2,s1,s5,s0,s2,s1', 'sigue la lista en ciclo: ' + seq.join());
  const p2 = [pass('s1'), pass('s0', 'request')];
  ok(chooseNext({ songs, sessionPasses: p2, prefs, now: NOW, rng: rngSeed(1) }) === 's2', 'tras una petición sigue la lista desde ella');
}

// 10. Peso por resultados (suave): la que más da sale más, pero no siempre
{
  const prefs = { ...basePrefs, auto: { ...basePrefs.auto, weightByResults: true } };
  const songStats = new Map(MIDDLE.map((id) => [id, { passes: 20, people: id === 's6' ? 80 : 20 }]));
  const played = [pass('s1')];
  const n = {}; const rng = rngSeed(9);
  for (let i = 0; i < 3000; i++) { const id = chooseNext({ songs, sessionPasses: played, songStats, prefs, now: NOW, rng }); n[id] = (n[id] || 0) + 1; }
  ok(n.s6 > n.s0 * 1.2, `más peso a la que más da (${n.s6} frente a ${n.s0})`);
  ok(n.s6 < 3000 * 0.5, 'pero el peso es suave');
}

// 12. Apertura y cierre en medio, y "nunca"
{
  const run = (auto, seed = 3, n = 14) => {
    const prefs = { ...basePrefs, auto: { ...basePrefs.auto, ...auto } };
    const rng = rngSeed(seed); const pl = [];
    for (let i = 0; i < n; i++) { const id = chooseNext({ songs, sessionPasses: pl, prefs, now: NOW, rng }); if (id == null) break; pl.push(pass(id)); }
    return pl.map((p) => p.songId);
  };
  for (const seed of [1, 2, 3]) {
    const ids = run({}, seed);
    ok(ids[0] === 's1' && ids.slice(1).includes('s1'), 'semilla ' + seed + ': por defecto la de apertura vuelve a salir en medio');
    const noOp = run({ openerInMiddle: false }, seed);
    ok(noOp[0] === 's1' && !noOp.slice(1).includes('s1'), 'semilla ' + seed + ': apertura solo al principio si se quita de en medio');
    const cl = run({ closersInMiddle: true }, seed, 9);
    ok(cl.includes('s7') && cl.includes('s8'), 'semilla ' + seed + ': las de cierre salen en medio si se pide');
    const nv = run({ never: ['s0', 's1'] }, seed);
    ok(!nv.includes('s0') && !nv.includes('s1'), 'semilla ' + seed + ': las de "nunca" no salen, ni como apertura');
  }
  // Todo en "nunca" salvo las de cierre: propone las de cierre antes que nada
  const prefs = { ...basePrefs, auto: { ...basePrefs.auto, never: MIDDLE } };
  ok(['s7', 's8'].includes(chooseNext({ songs, sessionPasses: [pass('s7')], prefs, now: NOW, rng: rngSeed(1) })), 'si solo quedan las de cierre, propone una');
  const all = { ...basePrefs, auto: { ...basePrefs.auto, never: songs.map((s) => s.id) } };
  ok(chooseNext({ songs, sessionPasses: [], prefs: all, now: NOW }) === null, 'todas en "nunca": nada');
  // Las excluidas de hoy siguen funcionando junto a las de "nunca"
  const today = new Date(NOW); const k = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
  const both = run({ never: ['s0'], excluded: { date: k, songIds: ['s2'] } }, 4);
  ok(!both.includes('s0') && !both.includes('s2'), 'nunca + excluidas hoy');
}

// 13. Cierre a mano con hora: tras tocar las de cierre no vuelve a empezar
{
  const since = t0 + 1;
  const pl = [pass('s1'), pass('s0'), pass('s2')];
  const ac = { sessionId: 'X', since };
  const closing = closingState({ prefs: basePrefs, now: NOW, sessionId: 'X', autoClosing: ac });
  ok(closing && closing.since === since, 'cierre a mano guarda la hora');
  ok(closingState({ prefs: basePrefs, now: NOW, sessionId: 'X', autoClosing: 'X' }) === true, 'formato viejo (solo id) sigue valiendo');
  ok(closingSessionId(ac) === 'X' && closingSessionId('X') === 'X' && closingSessionId(null) === null, 'closingSessionId');
  const seq = [];
  for (let i = 0; i < 5; i++) {
    const id = chooseNext({ songs, sessionPasses: pl, prefs: basePrefs, now: NOW, closing, rng: rngSeed(i + 1) });
    seq.push(id); pl.push(pass(id));
  }
  ok(seq[0] === 's7' && seq[1] === 's8', 'cierre: las dos de cierre en orden (' + seq.join(',') + ')');
  ok(!seq.slice(2).includes('s7') && !seq.slice(2).includes('s8'), 'cierre: no vuelve a proponer las de cierre (' + seq.join(',') + ')');
}

// 11. Sin canciones
ok(chooseNext({ songs: [], sessionPasses: [], prefs: basePrefs, now: NOW }) === null, 'sin canciones: null');

console.log(`${checks - fails}/${checks} comprobaciones correctas`);
if (fails) process.exit(1);
