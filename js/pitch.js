// Detección de tono (YIN) y nombres de notas. Lógica pura, sin DOM: se prueba con node
// (test/pitch.test.mjs).

// Opciones por defecto del detector. La trompeta en Si♭ suena de ~E3 (165 Hz) a ~D6 (1175 Hz);
// dejamos margen por abajo (pedales) y por arriba (agudos).
export const PITCH_DEFAULTS = {
  minFreq: 70,       // Hz
  maxFreq: 1600,     // Hz
  threshold: 0.12,   // umbral de YIN sobre la diferencia normalizada
  rmsMin: 0.01,      // por debajo de esto se considera silencio
};

// YIN: diferencia, diferencia acumulada normalizada (CMND), umbral absoluto,
// mínimo local e interpolación parabólica.
// Devuelve {freq, clarity} (clarity 0..1, 1 = periodo perfecto) o null si no hay tono claro.
export function detectPitch(buf, sampleRate, opts = {}) {
  const o = { ...PITCH_DEFAULTS, ...opts };
  const n = buf.length;
  if (!n || !sampleRate) return null;

  // Silencio: RMS
  let sum = 0;
  for (let i = 0; i < n; i++) sum += buf[i] * buf[i];
  const rms = Math.sqrt(sum / n);
  if (rms < o.rmsMin) return null;

  const tauMin = Math.max(2, Math.floor(sampleRate / o.maxFreq));
  const tauMax = Math.min(Math.ceil(sampleRate / o.minFreq), Math.floor(n / 2));
  if (tauMax <= tauMin + 2) return null;
  const w = n - tauMax; // ventana de integración (lo más larga posible)

  // Diferencia d(tau) para tau = 1..tauMax
  const top = tauMax;
  const d = new Float32Array(top + 1);
  for (let tau = 1; tau <= top; tau++) {
    let s = 0;
    for (let i = 0; i < w; i++) {
      const diff = buf[i] - buf[i + tau];
      s += diff * diff;
    }
    d[tau] = s;
  }

  // Diferencia acumulada normalizada
  const cm = new Float32Array(top + 1);
  cm[0] = 1;
  let run = 0;
  for (let tau = 1; tau <= top; tau++) {
    run += d[tau];
    cm[tau] = run > 0 ? d[tau] * tau / run : 1;
  }

  // Primer tau por debajo del umbral, bajando hasta su mínimo local
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (cm[t] < o.threshold) {
      // Mínimo del valle (con ruido la curva tiene dientes: no paramos en el primero)
      tau = t;
      const end = Math.min(tauMax, t + Math.max(2, Math.floor(t / 4)));
      for (let j = t + 1; j <= end && cm[j] < o.threshold * 1.5; j++) if (cm[j] < cm[tau]) tau = j;
      break;
    }
  }
  // Sin nada bajo el umbral (ruido): el primer mínimo local cercano al mínimo global,
  // para no saltar a la octava de abajo (2×, 3× el periodo)
  if (tau < 0) {
    let best = tauMin;
    for (let t = tauMin + 1; t <= tauMax; t++) if (cm[t] < cm[best]) best = t;
    if (cm[best] >= 0.45) return null;
    const lim = cm[best] + 0.06;
    for (let t = tauMin + 1; t < tauMax; t++) {
      if (cm[t] <= lim && cm[t] <= cm[t - 1] && cm[t] <= cm[t + 1]) { tau = t; break; }
    }
    if (tau < 0) tau = best;
  }
  // Antisalto de octava: con armónicos agudos fuertes y un periodo que no cae en muestra
  // entera, el valle del periodo real puede quedar justo por encima del umbral y el de 2× o
  // 3× por debajo. Si en tau/m hay también un valle claro, el periodo es ese.
  for (const m of [3, 2]) {
    const c = Math.round(tau / m);
    if (c - 2 < tauMin) continue;
    let b = c;
    for (let j = c - 2; j <= c + 2; j++) if (cm[j] < cm[b]) b = j;
    if (cm[b] < Math.min(0.25, cm[tau] + 0.08) && cm[b] <= cm[b - 1] && cm[b] <= cm[b + 1]) { tau = b; break; }
  }
  // En el borde no hay vecinos para interpolar
  if (tau <= 1 || tau >= top) return null;

  const ref = run / top; // valor medio de d (techo de los valles)
  const period0 = tau + parabolic(d, tau, ref, Math.max(1, Math.floor(tau / 4)));

  // Afinado fino: medimos el mínimo en el múltiplo más alto del periodo que cabe en la
  // ventana y dividimos. El error de la interpolación y del ruido se divide entre k.
  let period = period0;
  const k = Math.floor((tauMax - 2) / period0);
  if (k >= 2) {
    const c = Math.round(k * period0);
    let t = c;
    const r = Math.max(2, Math.ceil(k * 0.5));
    for (let j = Math.max(2, c - r); j <= Math.min(tauMax - 1, c + r); j++) if (d[j] < d[t]) t = j;
    if (t > 1 && t < top) {
      const pk = (t + parabolic(d, t, ref, Math.max(1, Math.floor(period0 / 4)))) / k;
      // Solo si es coherente con la primera estimación
      if (Math.abs(pk - period0) < 0.5 + period0 * 0.01) period = pk;
    }
  }
  const freq = sampleRate / period;
  if (freq < o.minFreq * 0.97 || freq > o.maxFreq * 1.03) return null;
  const clarity = Math.max(0, Math.min(1, 1 - cm[tau]));
  return { freq, clarity };
}

// Desplazamiento del mínimo de d alrededor de t con una parábola ajustada por mínimos
// cuadrados. Con ruido, tres puntos no bastan: usamos toda la zona "cuadrática" del valle
// (hasta un 15 % de su profundidad, como mucho 1/4 de periodo).
function parabolic(d, t, ref, maxH) {
  const base = d[t];
  const lim = base + 0.15 * Math.max(0, ref - base);
  let h = 1;
  while (h < maxH && t - h - 1 >= 1 && t + h + 1 < d.length
    && d[t - h - 1] <= lim && d[t + h + 1] <= lim) h++;
  let s0 = 0, s2 = 0, s4 = 0, sy = 0, sxy = 0, sx2y = 0;
  for (let x = -h; x <= h; x++) {
    const y = d[t + x];
    const x2 = x * x;
    s0++; s2 += x2; s4 += x2 * x2; sy += y; sxy += x * y; sx2y += x2 * y;
  }
  const b = sxy / s2;
  const c = (s0 * sx2y - s2 * sy) / (s0 * s4 - s2 * s2);
  if (!(c > 0)) return 0;
  const sh = -b / (2 * c);
  return isFinite(sh) && Math.abs(sh) <= h ? sh : 0;
}

// Frecuencia -> {midi (entero), cents (-50..+50), exact (midi con decimales)}
export function noteFromFreq(freq, aRef = 442) {
  if (!(freq > 0) || !(aRef > 0)) return null;
  const exact = 69 + 12 * Math.log2(freq / aRef);
  const midi = Math.round(exact);
  const cents = (exact - midi) * 100;
  return { midi, cents, exact };
}

// Frecuencia de una nota midi con la referencia dada
export function freqFromMidi(midi, aRef = 442) {
  return aRef * Math.pow(2, (midi - 69) / 12);
}

export const SOLFEO = ['Do', 'Re♭', 'Re', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];
export const LETTERS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

// Semitonos que la trompeta en Si♭ escribe por encima del sonido real.
export const BB_TRANSPOSE = 2;

// midi de concierto -> nombre a mostrar.
// mode 'bb' = nota escrita para trompeta en Si♭ (2 semitonos por encima); 'concert' = nota real.
// Devuelve {name:'Do', octave:4, letter:'C4', midi:60}
export function noteName(midi, mode = 'bb') {
  const m = Math.round(midi) + (mode === 'bb' ? BB_TRANSPOSE : 0);
  const pc = ((m % 12) + 12) % 12;
  const octave = Math.floor(m / 12) - 1;
  return { name: SOLFEO[pc], octave, letter: LETTERS[pc] + octave, midi: m };
}
