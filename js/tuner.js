// Afinador cromático: panel compacto encima del contador en la pantalla Tocar.
// Plegable (prefs.tunerOpen), se enciende y apaga; el micrófono solo está abierto mientras
// el panel está desplegado, encendido, en la pestaña Tocar y con la app visible.
import { h, stepper, segmented, haptic } from './ui.js';
import { on } from './bus.js';
import { getPrefs, setPrefs } from './db.js';
import { registerSettingsSection } from './settings.js';
import { detectPitch, noteFromFreq, noteName } from './pitch.js';

const A_MIN = 415;
const A_MAX = 466;
const IN_TUNE = 5;          // cents
const MIN_CLARITY = 0.8;    // lecturas menos claras se ignoran
const HOLD_MS = 1500;       // cuánto se mantiene la última nota al dejar de sonar
const DIM_MS = 250;         // a partir de aquí la nota retenida se ve atenuada
const DETECT_EVERY_MS = 40; // ~25 lecturas por segundo
const HIST = 5;             // lecturas para la mediana

const clampA = (v) => Math.min(A_MAX, Math.max(A_MIN, Math.round(Number(v) || 442)));
const median = (arr) => { const s = [...arr].sort((a, b) => a - b); return s[s.length >> 1]; };
const fmtHz = (f) => f.toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

// ---------- Ajustes ----------
registerSettingsSection({
  id: 'afinador', title: 'Afinador', order: 30,
  async render(el) {
    const prefs = await getPrefs();
    const st = stepper(clampA(prefs.aRef), async (v) => {
      const c = clampA(v);
      if (c !== v) st.setValue(c);
      await setPrefs({ aRef: c });
    }, { min: A_MIN, label: 'La de referencia' });
    el.append(
      h('div', { class: 'field' },
        h('span', { class: 'field-label' }, `La de referencia (Hz, de ${A_MIN} a ${A_MAX})`),
        h('div', { class: 'row tuner-set-row' }, st,
          h('button', { class: 'btn btn-sm', onclick: async () => { st.setValue(442); await setPrefs({ aRef: 442 }); } }, '442'))),
      h('div', { class: 'field' },
        h('span', { class: 'field-label' }, 'Qué nota ves'),
        segmented([
          { value: 'bb', label: 'Escrita Si♭' },
          { value: 'concert', label: 'Real (concierto)' },
        ], prefs.transpose === 'concert' ? 'concert' : 'bb', (v) => setPrefs({ transpose: v })),
        h('p', { class: 'muted small' }, 'Escrita: lo que lees en la partitura de trompeta en Si♭ (un tono por encima de lo que suena). Real: la nota que suena de verdad.')),
    );
  },
});

// ---------- Panel ----------
export async function mountTuner(el) {
  let prefs = await getPrefs();
  let open = prefs.tunerOpen !== false;
  let wantOn = false;    // el usuario lo ha encendido
  let running = null;    // {ctx, stream, analyser, buf, raf}
  let startToken = 0;
  let currentTab = 'tocar';

  // Estado de la lectura
  let hist = [];         // midi con decimales (concierto)
  let pending = null;    // lectura que parece una nota nueva (esperando confirmación)
  let lastAt = 0;        // última lectura válida
  let lastFreq = 0;
  let lastDetect = 0;

  // --- DOM ---
  const chev = h('span', { class: 'tuner-chev', 'aria-hidden': 'true' }, '▸');
  const foldBtn = h('button', { class: 'tuner-fold', 'aria-expanded': String(open) }, chev, h('span', { class: 'tuner-title' }, 'Afinador'));
  const modeBb = h('button', { class: 'tuner-mode-btn', title: 'Nota escrita para trompeta en Si♭' }, 'Si♭');
  const modeC = h('button', { class: 'tuner-mode-btn', title: 'Nota real (de concierto)' }, 'Real');
  const modeSw = h('div', { class: 'tuner-mode', role: 'group', 'aria-label': 'Nota escrita o real' }, modeBb, modeC);
  const powerBtn = h('button', { class: 'tuner-power', 'aria-label': 'Encender afinador', 'aria-pressed': 'false' },
    h('span', { class: 'tuner-power-ico', html: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path fill="currentColor" d="M11 2h2v10h-2V2Zm6.36 3.05 1.42-1.42A9.96 9.96 0 0 1 22 11c0 5.52-4.48 10-10 10S2 16.52 2 11c0-2.88 1.22-5.48 3.22-7.37l1.42 1.42A7.96 7.96 0 0 0 4 11a8 8 0 0 0 16 0c0-2.3-.98-4.37-2.64-5.95Z"/></svg>' }),
    h('span', { class: 'tuner-power-txt' }, 'Encender'));
  const head = h('div', { class: 'tuner-head' }, foldBtn, modeSw, powerBtn);

  const nameEl = h('span', { class: 'tuner-name' }, '–');
  const octEl = h('span', { class: 'tuner-oct' }, '');
  const noteEl = h('div', { class: 'tuner-note', 'aria-live': 'off' }, nameEl, octEl);
  const centsEl = h('div', { class: 'tuner-cents num' }, '');
  const hzEl = h('div', { class: 'tuner-hz num' }, '');
  const otherEl = h('div', { class: 'tuner-other' }, '');
  const info = h('div', { class: 'tuner-info' }, centsEl, hzEl, otherEl);
  const readout = h('div', { class: 'tuner-readout' }, noteEl, info);

  const needle = h('div', { class: 'tuner-needle' });
  const meter = h('div', { class: 'tuner-meter', 'aria-hidden': 'true' },
    h('div', { class: 'tuner-zone' }),
    h('div', { class: 'tuner-tick t-50' }), h('div', { class: 'tuner-tick t-25' }), h('div', { class: 'tuner-tick t0' }),
    h('div', { class: 'tuner-tick t25' }), h('div', { class: 'tuner-tick t50' }),
    h('span', { class: 'tuner-lbl l-50' }, '−50'), h('span', { class: 'tuner-lbl l0' }, '0'), h('span', { class: 'tuner-lbl l50' }, '+50'),
    needle);
  const live = h('div', { class: 'tuner-live' }, readout, meter);
  const msg = h('p', { class: 'tuner-msg' }, '');
  const body = h('div', { class: 'tuner-body' }, live, msg);
  const root = h('section', { class: 'tuner', 'aria-label': 'Afinador' }, head, body);
  el.append(root);

  // --- Pintar estado general ---
  function paintFrame() {
    root.classList.toggle('open', open);
    root.classList.toggle('on', !!running);
    foldBtn.setAttribute('aria-expanded', String(open));
    foldBtn.setAttribute('aria-label', open ? 'Plegar afinador' : 'Desplegar afinador');
    body.hidden = !open;
    modeSw.hidden = !open;
    const isOn = wantOn;
    powerBtn.setAttribute('aria-pressed', String(isOn));
    powerBtn.setAttribute('aria-label', isOn ? 'Apagar afinador' : 'Encender afinador');
    powerBtn.querySelector('.tuner-power-txt').textContent = isOn ? 'Apagar' : 'Encender';
    powerBtn.classList.toggle('is-on', isOn);
    const bb = prefs.transpose !== 'concert';
    modeBb.classList.toggle('on', bb); modeBb.setAttribute('aria-pressed', String(bb));
    modeC.classList.toggle('on', !bb); modeC.setAttribute('aria-pressed', String(!bb));
    live.hidden = !running;
    if (!running && !msg.dataset.error) {
      msg.textContent = wantOn ? 'Abriendo el micrófono…' : 'Apagado. Pulsa ⏻ para afinar.';
    }
    msg.hidden = !!running && !msg.dataset.error;
  }

  function setError(text) {
    if (text) { msg.dataset.error = '1'; msg.textContent = text; msg.classList.add('err'); }
    else { delete msg.dataset.error; msg.classList.remove('err'); }
  }

  function resetReading() {
    hist = []; pending = null; lastAt = 0; lastFreq = 0;
    nameEl.textContent = '–'; octEl.textContent = '';
    centsEl.textContent = ''; hzEl.textContent = 'Toca una nota'; otherEl.textContent = '';
    root.classList.remove('intune', 'held', 'sounding');
    needle.style.left = '50%';
  }

  function paintReading(now) {
    if (!lastAt || now - lastAt > HOLD_MS) {
      if (lastAt) resetReading();
      return;
    }
    const exact = median(hist);
    const midi = Math.round(exact);
    const cents = (exact - midi) * 100;
    const mode = prefs.transpose === 'concert' ? 'concert' : 'bb';
    const n = noteName(midi, mode);
    const other = noteName(midi, mode === 'bb' ? 'concert' : 'bb');
    if (nameEl.textContent !== n.name) nameEl.textContent = n.name;
    const oct = String(n.octave);
    if (octEl.textContent !== oct) octEl.textContent = oct;
    const c = Math.round(cents);
    centsEl.textContent = (c > 0 ? '+' : c < 0 ? '−' : '±') + Math.abs(c) + ' cents';
    hzEl.textContent = fmtHz(lastFreq) + ' Hz · La ' + prefs.aRef;
    otherEl.textContent = (mode === 'bb' ? 'Suena ' : 'Si♭: ') + other.name + other.octave + ' · ' + n.letter;
    const pos = 50 + Math.max(-50, Math.min(50, cents));
    needle.style.left = pos + '%';
    root.classList.add('sounding');
    root.classList.toggle('intune', Math.abs(cents) <= IN_TUNE);
    root.classList.toggle('held', now - lastAt > DIM_MS);
  }

  // --- Lectura ---
  function feed(freq, now) {
    const r = noteFromFreq(freq, prefs.aRef);
    if (!r) return;
    const x = r.exact;
    if (hist.length && Math.abs(x - median(hist)) > 0.6) {
      // ¿Nota nueva? Hacen falta dos lecturas seguidas parecidas para cambiar.
      if (pending != null && Math.abs(x - pending) < 0.6) { hist = [pending, x]; pending = null; }
      else { pending = x; return; }
    } else {
      pending = null;
      hist.push(x);
      if (hist.length > HIST) hist.shift();
    }
    lastAt = now; lastFreq = freq;
  }

  function loop() {
    if (!running) return;
    running.raf = requestAnimationFrame(loop);
    const now = performance.now();
    if (now - lastDetect >= DETECT_EVERY_MS) {
      lastDetect = now;
      running.analyser.getFloatTimeDomainData(running.buf);
      const res = detectPitch(running.buf, running.ctx.sampleRate);
      if (res && res.clarity >= MIN_CLARITY) feed(res.freq, now);
    }
    paintReading(now);
  }

  // --- Micrófono ---
  let starting = false;
  async function start() {
    if (running || starting) return;
    starting = true;
    try { await doStart(); } finally { starting = false; }
  }

  async function doStart() {
    const token = ++startToken;
    setError(null);
    paintFrame();
    if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
      setError('Este navegador no deja usar el micrófono aquí. Abre la app instalada o desde su dirección https.');
      wantOn = false; paintFrame();
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        video: false,
      });
    } catch (e) {
      if (token !== startToken) return;
      wantOn = false;
      const name = e?.name || '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setError('No tengo permiso para el micrófono. Toca el candado o los ajustes del sitio en Chrome, permite el micrófono y vuelve a pulsar Encender.');
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        setError('No encuentro ningún micrófono en el móvil.');
      } else if (name === 'NotReadableError' || name === 'AbortError') {
        setError('El micrófono lo está usando otra app. Ciérrala y vuelve a pulsar Encender.');
      } else {
        setError('No he podido abrir el micrófono' + (e?.message ? ': ' + e.message : '.'));
      }
      haptic(60);
      paintFrame();
      return;
    }
    // Si mientras tanto se ha apagado, se ha plegado o se ha cambiado de pestaña
    if (token !== startToken || !shouldRun()) { stream.getTracks().forEach((t) => t.stop()); return; }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC({ latencyHint: 'interactive' });
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = ctx.sampleRate > 50000 ? 4096 : 2048;
      analyser.smoothingTimeConstant = 0;
      src.connect(analyser);
      running = { ctx, stream, analyser, src, buf: new Float32Array(analyser.fftSize), raf: 0 };
      // Si el sistema corta el micrófono (llamada, otra app), lo damos por apagado
      stream.getAudioTracks()[0]?.addEventListener('ended', () => { wantOn = false; stop(); });
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      wantOn = false;
      setError('No he podido preparar el audio: ' + (e?.message || e));
      paintFrame();
      return;
    }
    resetReading();
    paintFrame();
    loop();
  }

  function stop() {
    startToken++;
    if (running) {
      cancelAnimationFrame(running.raf);
      try { running.src.disconnect(); } catch (e) { /* nada */ }
      running.stream.getTracks().forEach((t) => t.stop());
      running.ctx.close().catch(() => {});
      running = null;
    }
    resetReading();
    paintFrame();
  }

  const shouldRun = () => wantOn && open && currentTab === 'tocar' && document.visibilityState === 'visible';

  // Arranca o para según el estado. Al ocultar o cambiar de pestaña se apaga del todo
  // (no se vuelve a encender solo).
  function sync() {
    if (shouldRun()) start();
    else stop();
  }

  // --- Acciones ---
  foldBtn.addEventListener('click', async () => {
    open = !open;
    if (!open) wantOn = false;
    haptic(15);
    sync();
    await setPrefs({ tunerOpen: open });
  });

  powerBtn.addEventListener('click', async () => {
    haptic(25);
    if (wantOn) { wantOn = false; setError(null); sync(); return; }
    wantOn = true;
    setError(null);
    if (!open) { open = true; sync(); await setPrefs({ tunerOpen: true }); }
    else sync();
  });

  const setMode = async (m) => {
    if ((prefs.transpose === 'concert' ? 'concert' : 'bb') === m) return;
    haptic(15);
    await setPrefs({ transpose: m });
  };
  modeBb.addEventListener('click', () => setMode('bb'));
  modeC.addEventListener('click', () => setMode('concert'));

  on('prefs', (p) => {
    prefs = p;
    const o = p.tunerOpen !== false;
    if (o !== open) { open = o; if (!open) wantOn = false; sync(); }
    paintFrame();
    if (running && lastAt) {
      // Recalcular con la nueva referencia o el nuevo modo
      hist = []; pending = null;
      feed(lastFreq, lastAt);
      paintReading(performance.now());
    }
  });

  on('tab', (t) => {
    currentTab = t;
    if (t !== 'tocar' && (running || wantOn)) { wantOn = false; stop(); }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' && (running || wantOn)) { wantOn = false; stop(); }
  });
  window.addEventListener('pagehide', () => { wantOn = false; stop(); });

  resetReading();
  paintFrame();
}
