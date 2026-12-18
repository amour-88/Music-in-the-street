// Estabilizador del afinador: convierte lecturas sueltas del detector (que tiemblan, y que
// con voz o ruido saltan) en una aguja suave y quieta. Lógica pura, sin DOM: se prueba con
// node (test/tuning.test.mjs).

export const STAB_DEFAULTS = {
  minClarity: 0.8,   // lecturas menos claras (ruido) se ignoran
  confirm: 3,        // lecturas seguidas y coherentes para aceptar una nota nueva (~120 ms)
  spread: 0.3,       // semitonos: las lecturas de confirmación tienen que estar así de juntas
  jump: 0.5,         // semitonos: más lejos de la nota actual = posible nota nueva
  window: 7,         // lecturas para la mediana
  tauMs: 200,        // suavizado de la aguja (constante de tiempo)
  holdMs: 1500,      // cuánto se mantiene la última nota al dejar de sonar
  maxHoldMs: 6000,   // con sonido pero sin nota clara, la última nota aguanta hasta aquí
  dimMs: 300,        // a partir de aquí la nota retenida se ve atenuada
  inTune: 10,        // cents: dentro = afinado (verde)
  outTune: 12,       // cents: para salir del verde (evita parpadeos en el borde)
};

export const median = (arr) => { const s = [...arr].sort((a, b) => a - b); return s[s.length >> 1]; };

export function createStabilizer(opts = {}) {
  const o = { ...STAB_DEFAULTS, ...opts };
  let hist = [];      // midi con decimales de la nota aceptada
  let cand = [];      // lecturas de una posible nota nueva
  let lastAt = 0;     // última lectura aceptada
  let heardAt = 0;    // último momento con sonido fuerte (aunque no diera nota clara)
  let shown = null;   // valor suavizado (midi con decimales)
  let lastStep = 0;
  let inTune = false;

  function reset() { hist = []; cand = []; lastAt = 0; heardAt = 0; shown = null; lastStep = 0; inTune = false; }

  // Sigue sonando algo (voz, ataque de la trompeta, vibrato) aunque no dé una nota clara:
  // no se borra la nota, se queda retenida. Así no salta a "Toca una nota" mientras suena.
  function heard(now) { if (lastAt) heardAt = now; }

  // exact: midi con decimales; clarity 0..1. Devuelve true si la lectura cuenta.
  function feed(exact, clarity, now) {
    if (!(exact > 0) || clarity < o.minClarity) return false;
    if (hist.length && Math.abs(exact - median(hist)) <= o.jump) {
      cand = [];
      hist.push(exact);
      if (hist.length > o.window) hist.shift();
      lastAt = now;
      return true;
    }
    // Nota nueva (o la primera): hacen falta varias lecturas seguidas y juntas.
    // La voz y el ruido cambian de altura todo el rato y no pasan este filtro.
    if (cand.length && Math.abs(exact - median(cand)) > o.spread) cand = [];
    cand.push(exact);
    if (cand.length < o.confirm) return false;
    const lo = Math.min(...cand), hi = Math.max(...cand);
    if (hi - lo > o.spread) { cand = cand.slice(-1); return false; }
    hist = cand.slice(-o.window);
    cand = [];
    shown = median(hist);   // nota nueva: la aguja salta directamente
    inTune = false;
    lastAt = now;
    return true;
  }

  // Estado para pintar, o null si no suena nada.
  function step(now) {
    const alive = Math.min(Math.max(lastAt, heardAt), lastAt + o.maxHoldMs);
    if (!lastAt || now - alive > o.holdMs) {
      if (lastAt) reset();
      return null;
    }
    const target = median(hist);
    if (shown == null) shown = target;
    const dt = lastStep ? Math.max(0, now - lastStep) : 0;
    lastStep = now;
    shown += (target - shown) * (1 - Math.exp(-dt / o.tauMs));
    const midi = Math.round(target);
    const cents = Math.max(-50, Math.min(50, (shown - midi) * 100));
    const a = Math.abs(cents);
    inTune = inTune ? a <= o.outTune : a <= o.inTune;
    return { midi, cents, exact: shown, inTune, held: now - lastAt > o.dimMs };
  }

  return { feed, step, reset, heard };
}

// Puerta de ruido que se adapta al ruido de fondo de la calle: solo deja pasar sonidos
// claramente más fuertes que el ambiente. learn() se llama solo con los fragmentos flojos que
// no pasan la puerta: así ni la voz ni la trompeta suben el umbral (antes, hablando un rato,
// el umbral subía hasta la voz y el afinador se quedaba sordo). Y nunca sube de maxFloor.
export function createGate({ minRms = 0.012, factor = 2.2, maxFloor = 0.02 } = {}) {
  let floor = 0.004;
  return {
    pass(rms) { return rms >= Math.max(minRms, floor * factor); },
    learn(rms) { floor = Math.min(maxFloor, floor * 0.97 + rms * 0.03); },
    get floor() { return floor; },
  };
}

export function rmsOf(buf) {
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / (buf.length || 1));
}
