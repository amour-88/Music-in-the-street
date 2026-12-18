// Prueba del estabilizador del afinador (aguja suave, sin saltos con voz o ruido).
// Ejecutar: node app/test/tuning.test.mjs
import { createStabilizer, createGate } from '../js/tuning.js';

let fails = 0;
let checks = 0;
function ok(cond, msg) {
  checks++;
  if (!cond) { fails++; console.log('FALLO: ' + msg); }
}
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

// 1. Nota temblorosa (±15 cents al azar) alrededor de +4 cents: la aguja se queda quieta cerca
{
  const st = createStabilizer();
  const r = rng(1);
  let t = 0, last = null, maxMove = 0, prev = null;
  for (let i = 0; i < 100; i++) {
    t += 40;
    st.feed(69.04 + (r() - 0.5) * 0.3, 0.95, t);
    for (let k = 0; k < 3; k++) {          // ~3 fotogramas por lectura
      last = st.step(t + k * 13);
      if (last && prev && i > 20) maxMove = Math.max(maxMove, Math.abs(last.cents - prev.cents));
      prev = last;
    }
  }
  ok(last && last.midi === 69, 'nota La reconocida');
  ok(last && Math.abs(last.cents - 4) < 6, 'cents cerca de +4 (sale ' + (last && last.cents.toFixed(1)) + ')');
  ok(maxMove < 4, 'la aguja no da saltos grandes entre fotogramas (máx ' + maxMove.toFixed(1) + ')');
  ok(last && last.inTune, 'dentro de ±10 cents = afinado');
}

// 2. Una lectura suelta de otra nota (ruido) no cambia la nota
{
  const st = createStabilizer();
  let t = 0;
  for (let i = 0; i < 10; i++) { t += 40; st.feed(62, 0.95, t); }
  t += 40; st.feed(67.3, 0.95, t);
  t += 40; st.feed(62, 0.95, t);
  ok(st.step(t).midi === 62, 'una lectura suelta no cambia la nota');
}

// 3. Voz: altura que cambia todo el rato, nunca se confirma una nota
{
  const st = createStabilizer();
  let t = 0, shown = 0;
  for (let i = 0; i < 40; i++) {
    t += 40;
    st.feed(55 + Math.sin(i * 0.9) * 2 + i * 0.07, 0.9, t);
    if (st.step(t)) shown++;
  }
  ok(shown === 0, 'la voz que se desliza no enseña notas (' + shown + ' fotogramas)');
}

// 4. Lecturas poco claras se ignoran
{
  const st = createStabilizer();
  let t = 0;
  for (let i = 0; i < 10; i++) { t += 40; st.feed(60, 0.6, t); }
  ok(st.step(t) === null, 'lecturas poco claras no cuentan');
}

// 5. Cambio de nota real: en 3 lecturas
{
  const st = createStabilizer();
  let t = 0;
  for (let i = 0; i < 10; i++) { t += 40; st.feed(60, 0.95, t); }
  for (let i = 0; i < 3; i++) { t += 40; st.feed(64.02, 0.95, t); }
  const r = st.step(t);
  ok(r.midi === 64 && Math.abs(r.cents - 2) < 1, 'nota nueva aceptada y la aguja salta a ella');
}

// 6. Verde con margen: entra a 10, no parpadea hasta pasar de 12
{
  const st = createStabilizer({ tauMs: 1 });
  let t = 0;
  for (let i = 0; i < 10; i++) { t += 40; st.feed(60.09, 0.95, t); }
  ok(st.step(t).inTune, '+9 cents = verde');
  for (let i = 0; i < 10; i++) { t += 40; st.feed(60.115, 0.95, t); }
  ok(st.step(t).inTune, '+11,5 cents sigue verde (margen)');
  for (let i = 0; i < 10; i++) { t += 40; st.feed(60.14, 0.95, t); }
  ok(!st.step(t).inTune, '+14 cents ya no es verde');
}

// 7. Al dejar de sonar se mantiene un momento y luego se borra
{
  const st = createStabilizer();
  let t = 0;
  for (let i = 0; i < 10; i++) { t += 40; st.feed(60, 0.95, t); }
  ok(st.step(t + 500)?.held === true, 'nota retenida tras dejar de sonar');
  ok(st.step(t + 2000) === null, 'y luego se borra');
}

// 8. Puerta de ruido: aprende el ambiente y deja pasar lo fuerte
{
  const g = createGate();
  for (let i = 0; i < 200; i++) g.learn(0.02);
  ok(!g.pass(0.025), 'ruido de fondo constante no pasa');
  ok(g.pass(0.2), 'la trompeta (mucho más fuerte) pasa');
}

// 9. Hablar mucho rato no deja el afinador sordo: la puerta no sube de su tope
{
  const g = createGate();
  for (let i = 0; i < 500; i++) g.learn(0.15);
  ok(g.pass(0.08), 'tras mucho ruido fuerte, la trompeta sigue pasando');
}

// 10. Mientras sigue sonando algo sin nota clara, la nota no se borra
{
  const st = createStabilizer();
  let t = 0;
  for (let i = 0; i < 10; i++) { t += 40; st.feed(60, 0.95, t); }
  for (let i = 0; i < 75; i++) { t += 40; st.heard(t); }
  ok(st.step(t) !== null, 'con sonido continuo (3 s) la nota sigue en pantalla');
  ok(st.step(t + 2000) === null, 'al callarse, se borra');
}

console.log(`${checks - fails}/${checks} comprobaciones bien`);
if (fails) process.exit(1);
