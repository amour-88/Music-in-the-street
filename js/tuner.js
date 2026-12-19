// Afinador cromático: panel grande en la mitad de abajo de la pantalla Tocar.
// Plegable (prefs.tunerOpen), se enciende y apaga; el micrófono solo está abierto mientras
// el panel está desplegado, encendido, en la pestaña Tocar y con la app visible.
import { h, stepper, segmented, haptic } from './ui.js';
import { on } from './bus.js';
import { getPrefs, setPrefs } from './db.js';
import { registerSettingsSection } from './settings.js';
import { detectPitch, noteFromFreq, noteName } from './pitch.js';
import { createStabilizer, createGate, rmsOf, STAB_DEFAULTS } from './tuning.js';

const A_MIN = 415;
const A_MAX = 466;
const IN_TUNE = STAB_DEFAULTS.inTune; // cents (±10 = afinado, verde)
const DETECT_EVERY_MS = 40; // ~25 lecturas por segundo

const clampA = (v) => Math.min(A_MAX, Math.max(A_MIN, Math.round(Number(v) || 442)));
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
// Va fijo en la mitad de abajo de la pantalla Tocar, encima de la barra de pestañas.
// Pone en :root la variable --tuner-h (su altura) para que el contenido y el panel del pase
// queden por encima y no se tapen.
export async function mountTuner(el) {
  let prefs = await getPrefs();
  let open = prefs.tunerOpen !== false;
  let wantOn = false;    // el usuario lo ha encendido
  let running = null;    // {ctx, stream, analyser, buf, raf}
  let startToken = 0;
  let currentTab = 'tocar';

  // Estado de la lectura
  let stab = createStabilizer();
  let gate = createGate();
  let lastFreq = 0;
  let lastDetect = 0;
  let wasInTune = false;

  // --- DOM ---
  const chev = h('span', { class: 'tuner-chev', 'aria-hidden': 'true' }, '▴');
  const foldBtn = h('button', { class: 'tuner-fold', 'aria-expanded': String(open) }, chev, h('span', { class: 'tuner-title' }, 'Afinador'));
  const modeBb = h('button', { class: 'tuner-mode-btn', title: 'Nota escrita para trompeta en Si♭' }, 'Si♭');
  const modeC = h('button', { class: 'tuner-mode-btn', title: 'Nota real (de concierto)' }, 'Real');
  const modeSw = h('div', { class: 'tuner-mode', role: 'group', 'aria-label': 'Nota escrita o real' }, modeBb, modeC);
  const powerBtn = h('button', { class: 'tuner-power', 'aria-label': 'Encender afinador', 'aria-pressed': 'false' },
    h('span', { class: 'tuner-power-ico', html: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M11 2h2v10h-2V2Zm6.36 3.05 1.42-1.42A9.96 9.96 0 0 1 22 11c0 5.52-4.48 10-10 10S2 16.52 2 11c0-2.88 1.22-5.48 3.22-7.37l1.42 1.42A7.96 7.96 0 0 0 4 11a8 8 0 0 0 16 0c0-2.3-.98-4.37-2.64-5.95Z"/></svg>' }),
    h('span', { class: 'tuner-power-txt' }, 'Encender'));
  const head = h('div', { class: 'tuner-head' }, foldBtn, modeSw, powerBtn);

  const nameEl = h('span', { class: 'tuner-name' }, '–');
  const octEl = h('span', { class: 'tuner-oct' }, '');
  const noteEl = h('div', { class: 'tuner-note', 'aria-live': 'off' }, nameEl, octEl);
  const stateEl = h('div', { class: 'tuner-state' }, '');
  const centsEl = h('span', { class: 'tuner-cents num' }, '');

  const needle = h('div', { class: 'tuner-needle' });
  const ticks = [];
  for (let c = -50; c <= 50; c += 10) {
    ticks.push(h('div', { class: 'tuner-tick' + (c === 0 ? ' t0' : c % 50 === 0 ? ' tend' : ''), style: `left:${50 + c}%` }));
  }
  const meter = h('div', { class: 'tuner-meter', 'aria-hidden': 'true' },
    h('div', { class: 'tuner-zone', style: `left:${50 - IN_TUNE}%;width:${IN_TUNE * 2}%` }),
    ...ticks, needle);
  const scale = h('div', { class: 'tuner-scale', 'aria-hidden': 'true' },
    h('span', {}, '−50'), centsEl, h('span', {}, '+50'));
  const subEl = h('div', { class: 'tuner-sub num' }, '');
  const live = h('div', { class: 'tuner-live' }, noteEl, stateEl, meter, scale, subEl);
  const msg = h('p', { class: 'tuner-msg' }, '');
  const body = h('div', { class: 'tuner-body' }, live, msg);
  const root = h('section', { class: 'tuner', 'aria-label': 'Afinador' }, head, body);
  el.append(root);

  // Altura del panel para que el resto de la pantalla le deje sitio
  const setH = () => document.documentElement.style.setProperty('--tuner-h', (root.offsetHeight || 0) + 'px');
  if ('ResizeObserver' in window) new ResizeObserver(() => requestAnimationFrame(setH)).observe(root);
  window.addEventListener('resize', setH);

  // Con el panel de abajo a la vista (pase en marcha o "Siguiente") el afinador ocupa justo el
  // hueco entre ese panel y las pestañas: así se ven enteros el panel y el afinador, sin
  // desplazar, y no asoma nada por detrás. Si el hueco es bajo, pasa a una fila (nota | aguja).
  // Con el panel minimizado se queda en la franja baja para dejar ver la lista de canciones.
  let dock = { shown: false, min: false, h: 0 };
  function fit() {
    const big = open && running;
    if (!dock.shown || dock.min || !big) {
      root.classList.toggle('compact', dock.shown);
      root.classList.remove('mid');
      root.style.height = '';
      setH();
      return;
    }
    const top = document.querySelector('.topbar')?.offsetHeight || 0;
    // Hueco de abajo que no es del afinador: la barra flotante con su margen y la zona segura del
    // móvil (barra de gestos). Se mide donde acaba el panel (fijo por abajo), no con --tabbar-h solo.
    const r = root.getBoundingClientRect();
    const below = r.height ? Math.max(0, window.innerHeight - r.bottom)
      : (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tabbar-h')) || 0);
    const avail = Math.max(110, Math.floor(window.innerHeight - top - below - dock.h - 16));
    root.classList.toggle('compact', avail < 190);
    root.classList.toggle('mid', avail >= 190 && avail < 340);
    root.style.setProperty('--tfree', (avail - 60) + 'px');
    root.style.height = avail + 'px';
    setH();
  }
  on('dock', (st) => { dock = st; fit(); });
  window.addEventListener('resize', fit);

  // --- Pintar estado general ---
  function paintFrame() {
    root.classList.toggle('open', open);
    root.classList.toggle('on', !!running);
    queueMicrotask(fit);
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
      msg.textContent = wantOn ? 'Abriendo el micrófono…' : 'Apagado. Pulsa Encender para afinar.';
    }
    msg.hidden = !!running && !msg.dataset.error;
    setH();
  }

  function setError(text) {
    if (text) { msg.dataset.error = '1'; msg.textContent = text; msg.classList.add('err'); }
    else { delete msg.dataset.error; msg.classList.remove('err'); }
  }

  function resetReading() {
    stab.reset(); lastFreq = 0; wasInTune = false;
    nameEl.textContent = '–'; octEl.textContent = '';
    stateEl.textContent = 'Toca una nota'; centsEl.textContent = '';
    subEl.textContent = 'La ' + prefs.aRef + ' Hz';
    root.classList.remove('intune', 'held', 'sounding', 'flat', 'sharp');
    needle.style.left = '50%';
  }

  function paintReading(now) {
    const r = stab.step(now);
    if (!r) {
      if (root.classList.contains('sounding')) resetReading();
      return;
    }
    const mode = prefs.transpose === 'concert' ? 'concert' : 'bb';
    const n = noteName(r.midi, mode);
    const other = noteName(r.midi, mode === 'bb' ? 'concert' : 'bb');
    if (nameEl.textContent !== n.name) nameEl.textContent = n.name;
    const oct = String(n.octave);
    if (octEl.textContent !== oct) octEl.textContent = oct;
    const c = Math.round(r.cents);
    centsEl.textContent = (c > 0 ? '+' : c < 0 ? '−' : '±') + Math.abs(c) + ' cents';
    const st = r.inTune ? 'Afinado' : r.cents < 0 ? 'Bajo · sube' : 'Alto · baja';
    if (stateEl.textContent !== st) stateEl.textContent = st;
    subEl.textContent = fmtHz(lastFreq) + ' Hz · La ' + prefs.aRef + ' · ' + (mode === 'bb' ? 'suena ' : 'Si♭: ') + other.name + other.octave;
    needle.style.left = (50 + r.cents) + '%';
    root.classList.add('sounding');
    root.classList.toggle('intune', r.inTune);
    root.classList.toggle('flat', !r.inTune && r.cents < 0);
    root.classList.toggle('sharp', !r.inTune && r.cents > 0);
    root.classList.toggle('held', r.held);
    if (r.inTune && !wasInTune && !r.held) haptic(12);
    wasInTune = r.inTune;
  }

  // --- Lectura ---
  function loop() {
    if (!running) return;
    running.raf = requestAnimationFrame(loop);
    const now = performance.now();
    if (now - lastDetect >= DETECT_EVERY_MS) {
      lastDetect = now;
      running.analyser.getFloatTimeDomainData(running.buf);
      const rms = rmsOf(running.buf);
      if (gate.pass(rms)) {
        const res = detectPitch(running.buf, running.ctx.sampleRate);
        const nf = res && noteFromFreq(res.freq, prefs.aRef);
        if (nf && stab.feed(nf.exact, res.clarity, now)) lastFreq = res.freq;
        else stab.heard(now); // suena algo sin nota clara: se mantiene la última nota
      } else {
        gate.learn(rms);      // solo lo flojo enseña cuánto ruido de fondo hay
      }
    }
    paintReading(now);
  }

  // --- Micrófono ---
  let starting = false;
  async function start() {
    if (running || starting) return;
    starting = true;
    try { await doStart(); } finally { starting = false; }
    // Apagado y encendido mientras se abría el micrófono: ese arranque se ha descartado y el
    // nuevo no pudo empezar (starting). Se vuelve a intentar para no quedarse en "Abriendo…".
    if (!running && shouldRun() && !msg.dataset.error) start();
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
      // Mientras se reanudaba el audio se ha apagado o se ha cambiado de pestaña: no dejar el micro abierto.
      if (token !== startToken || !shouldRun()) {
        ctx.close().catch(() => {});
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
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

  // Al empezar una canción el afinador se enciende solo (si estaba apagado).
  // Solo con Tocar a la vista: si el pase empieza solo (automático) estando en otra pestaña o con la
  // app en segundo plano, no se queda marcado "Apagar" con el micrófono cerrado.
  on('tuner-on', async () => {
    if (wantOn || currentTab !== 'tocar' || document.visibilityState !== 'visible') return;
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
    const aChanged = p.aRef !== prefs.aRef;
    prefs = p;
    const o = p.tunerOpen !== false;
    if (o !== open) { open = o; if (!open) wantOn = false; sync(); }
    paintFrame();
    // Con otra referencia las lecturas guardadas ya no valen: se empieza de nuevo
    if (running && aChanged) resetReading();
  });

  on('tab', (t) => {
    currentTab = t;
    requestAnimationFrame(setH);
    if (t !== 'tocar' && (running || wantOn)) { wantOn = false; stop(); }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' && (running || wantOn)) { wantOn = false; stop(); }
  });
  window.addEventListener('pagehide', () => { wantOn = false; stop(); });

  resetReading();
  paintFrame();
}
