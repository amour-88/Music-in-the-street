// Prueba del detector de tono y de los nombres de notas.
// Ejecutar: node app/test/pitch.test.mjs
import { detectPitch, noteFromFreq, noteName, freqFromMidi } from '../js/pitch.js';

let fails = 0;
let checks = 0;
function ok(cond, msg) {
  checks++;
  if (!cond) { fails++; console.log('FALLO: ' + msg); }
}

// Generador pseudoaleatorio con semilla (resultados repetibles)
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Ruido aproximadamente gaussiano
function gauss(r) { return (r() + r() + r() + r() - 2) * Math.sqrt(3); }

// Formas de onda: lista de amplitudes de armónicos (1.º = fundamental)
const WAVES = {
  seno: () => [1],
  sierra: (f, sr) => { const a = []; for (let k = 1; k * f < sr / 2; k++) a.push(1 / k); return a; },
  // Trompeta: fundamental más débil que los armónicos 2.º-4.º y espectro rico
  trompeta: (f, sr) => [0.45, 1, 0.95, 0.75, 0.6, 0.45, 0.35, 0.25, 0.18, 0.12, 0.08, 0.05].filter((_, i) => (i + 1) * f < sr / 2),
  // Grave con fundamental muy débil y 2.º armónico dominante (caso difícil para la octava)
  grave: (f, sr) => [0.15, 1, 0.6, 0.5, 0.3, 0.25, 0.15, 0.1].filter((_, i) => (i + 1) * f < sr / 2),
};

function synth(freq, sr, n, amps, { noise = 0, seed = 1 } = {}) {
  const r = rng(seed);
  const phases = amps.map(() => r() * 2 * Math.PI);
  const buf = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let k = 0; k < amps.length; k++) v += amps[k] * Math.sin(2 * Math.PI * freq * (k + 1) * i / sr + phases[k]);
    buf[i] = v;
    if (Math.abs(v) > peak) peak = Math.abs(v);
  }
  // Normaliza a 0.5 de pico y añade ruido (noise = amplitud RMS relativa a la señal)
  let sig = 0;
  for (let i = 0; i < n; i++) { buf[i] = buf[i] / peak * 0.5; sig += buf[i] * buf[i]; }
  const sigRms = Math.sqrt(sig / n);
  if (noise) for (let i = 0; i < n; i++) buf[i] += gauss(r) * sigRms * noise;
  return buf;
}

// ---------- Detector ----------
const A = 442;
const LOW = 52;  // E3 de concierto
const HIGH = 86; // D6 de concierto
let worst = 0;
let worstCase = '';
let octaveJumps = 0;
let nulls = 0;
let cases = 0;
const t0 = Date.now();

for (const sr of [44100, 48000]) {
  for (const n of [2048, 4096]) {
    for (const [waveName, waveFn] of Object.entries(WAVES)) {
      for (const noise of [0, 0.1, 0.3]) { // sin ruido, SNR 20 dB, SNR ~10 dB
        for (let midi = LOW; midi <= HIGH; midi++) {
          for (const detune of [0, -23, 37]) {
            const f = freqFromMidi(midi + detune / 100, A);
            const buf = synth(f, sr, n, waveFn(f, sr), { noise, seed: midi * 131 + detune + n + sr });
            const res = detectPitch(buf, sr);
            const label = `${waveName} ${f.toFixed(2)} Hz sr=${sr} n=${n} ruido=${noise}`;
            cases++;
            if (!res) { nulls++; ok(false, 'sin lectura: ' + label); continue; }
            const err = 1200 * Math.log2(res.freq / f);
            if (Math.abs(Math.abs(err) - 1200) < 100 || Math.abs(err) > 600) octaveJumps++;
            if (Math.abs(err) > worst) { worst = Math.abs(err); worstCase = label + ` -> ${res.freq.toFixed(2)} Hz`; }
            ok(Math.abs(err) < 3, `error ${err.toFixed(2)} cents: ${label} -> ${res.freq.toFixed(2)} Hz`);
          }
        }
      }
    }
  }
}
console.log(`Detector: ${cases} casos, peor error ${worst.toFixed(3)} cents (${worstCase}), saltos de octava ${octaveJumps}, sin lectura ${nulls}, ${Date.now() - t0} ms`);
ok(octaveJumps === 0, 'hay saltos de octava');

// Silencio y ruido puro no dan nota
ok(detectPitch(new Float32Array(2048), 48000) === null, 'silencio debe dar null');
{
  const r = rng(7);
  const quiet = new Float32Array(2048).map(() => gauss(r) * 0.002);
  ok(detectPitch(quiet, 48000) === null, 'ruido muy bajo debe dar null');
  const loudNoise = new Float32Array(4096).map(() => gauss(r) * 0.2);
  ok(detectPitch(loudNoise, 44100) === null, 'ruido blanco fuerte no debe dar nota');
}

// ---------- noteFromFreq con La=442 ----------
{
  const a = noteFromFreq(442, 442);
  ok(a.midi === 69 && Math.abs(a.cents) < 1e-9, 'La4 = 442 Hz con aRef 442');
  const a440 = noteFromFreq(440, 442);
  ok(a440.midi === 69 && Math.abs(a440.cents - 1200 * Math.log2(440 / 442)) < 1e-9, '440 Hz es La4 algo bajo con aRef 442');
  ok(Math.abs(a440.cents + 7.85) < 0.05, '440 Hz respecto a 442 = −7,85 cents');
  const bb3 = freqFromMidi(58, 442); // Si♭3 de concierto
  const r = noteFromFreq(bb3, 442);
  ok(r.midi === 58 && Math.abs(r.cents) < 1e-6, 'Si♭3 de concierto con aRef 442');
  const sharp = noteFromFreq(freqFromMidi(60.2, 442), 442);
  ok(sharp.midi === 60 && Math.abs(sharp.cents - 20) < 1e-6, 'Do4 +20 cents');
  const flatEdge = noteFromFreq(freqFromMidi(60.6, 442), 442);
  ok(flatEdge.midi === 61 && Math.abs(flatEdge.cents + 40) < 1e-6, 'redondeo a la nota más cercana');
}

// ---------- Nombres y transposición Si♭ ----------
{
  const c = noteName(58, 'concert');
  ok(c.name === 'Si♭' && c.octave === 3 && c.letter === 'B♭3', 'Si♭3 de concierto: ' + JSON.stringify(c));
  const w = noteName(58, 'bb');
  ok(w.name === 'Do' && w.octave === 4 && w.letter === 'C4', 'Si♭3 de concierto = Do4 escrito: ' + JSON.stringify(w));
  ok(noteName(69, 'concert').letter === 'A4' && noteName(69, 'concert').name === 'La', 'La4');
  ok(noteName(69, 'bb').name === 'Si' && noteName(69, 'bb').octave === 4, 'La4 concierto = Si4 escrito');
  ok(noteName(70, 'concert').letter === 'B♭4', 'B♭4');
  ok(noteName(70, 'bb').letter === 'C5' && noteName(70, 'bb').name === 'Do', 'B♭4 concierto = Do5 escrito (cambio de octava)');
  ok(noteName(52, 'bb').name === 'Fa♯' && noteName(52, 'bb').octave === 3, 'Mi3 concierto = Fa♯3 escrito (nota más grave de la trompeta)');
  const names = [];
  for (let m = 60; m < 72; m++) names.push(noteName(m, 'concert').name);
  ok(names.join(',') === 'Do,Re♭,Re,Mi♭,Mi,Fa,Fa♯,Sol,La♭,La,Si♭,Si', 'escala: ' + names.join(','));
  // Cadena completa: frecuencia -> nota escrita
  const f = freqFromMidi(58, 442) * Math.pow(2, 4 / 1200);
  const nf = noteFromFreq(f, 442);
  const nn = noteName(nf.midi, 'bb');
  ok(nn.name === 'Do' && nn.octave === 4 && Math.abs(nf.cents - 4) < 1e-6, 'Si♭3 +4 cents -> Do4 escrito +4');
}

console.log(`${checks - fails}/${checks} comprobaciones correctas`);
if (fails) { console.log(`${fails} FALLOS`); process.exit(1); }
console.log('OK');
