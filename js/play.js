// Pantalla Tocar (debajo del afinador): sesión, franja de lo tocado, modo automático,
// pase en marcha con monedas y billetes, lista de canciones y mini notas de hoy.
import { get, put, getSongs, getPrefs, setAutoPrefs, setPrefs, getKV, setKV, getOpenSession, passesOfSession, passesBetween, notesBetween, getAll } from './db.js';
import { on, emit } from './bus.js';
import { people, dayNumbers, dayKey, dayRange, activeVersion, placePath } from './model.js';
import {
  h, clear, toast, confirmDialog, toggle, haptic, HAPTIC, bump, plural, fmtHMS, fmtClock, fmtMMSS, fmtAgo, fmtDate, fmtDur,
} from './ui.js';
import {
  startSession, endSession, ensureSessionForPass, checkAutoClose, saveActivePass,
  buildActivePass, tapActive, undoActive, songStats, sortSongs, leastRecentProposal,
} from './session.js';
import { openPlacePicker, getCurrentPlaceId, setCurrentPlaceId } from './places.js';
import { openPassEditor, openNoteEditor, openSessionEditor } from './editors.js';
import { proposeNext, isClosing } from './auto.js';
import './notes.js';
import './repertoire.js';

const S = {
  prefs: null, songs: [], session: null, active: null,
  sessPasses: [], todayPasses: [], todayNotes: [], places: new Map(), placeId: null,
  requestNext: false, proposal: null, proposalKey: '', skip: [], autoClosing: null,
  bumpPrev: null, busy: false, dockMin: false, lastMinute: -1, lastAutoCheck: 0,
};
let R = {};            // nodos de la pantalla
let P = null;          // nodos del panel del pase en marcha
let panelKey = '';
let localWrites = 0;   // escrituras de 'activePass' hechas aquí (para no redibujar por ellas)
// Pases ya parados o cancelados aquí (startedAt): si una recarga lee de kv una copia vieja
// mientras se guarda, no la resucita (evita guardar el mismo pase dos veces).
const finished = new Set();
let prevQueue = Promise.resolve(); // toques en la franja "Anterior", de uno en uno

// ---------------------------------------------------------------------
// Datos
// ---------------------------------------------------------------------

async function load() {
  const now = Date.now();
  const [from, to] = dayRange(dayKey(now));
  const [prefs, songs, session, kvActive, todayPasses, todayNotes, placesArr, placeId, autoClosing] = await Promise.all([
    getPrefs(), getSongs(), getOpenSession(), getKV('activePass', null),
    passesBetween(from, to), notesBetween(from, to), getAll('places'), getCurrentPlaceId(), getKV('autoClosing', null),
  ]);
  S.prefs = prefs; S.songs = songs; S.session = session;
  S.todayPasses = todayPasses; S.todayNotes = todayNotes;
  S.places = new Map(placesArr.map((p) => [p.id, p]));
  S.placeId = placeId; S.autoClosing = autoClosing;
  S.sessPasses = session ? await passesOfSession(session.id) : [];
  // El pase en memoria manda (puede haber toques aún guardándose); de kv solo tomo el sitio.
  if (!kvActive || finished.has(kvActive.startedAt)) S.active = null;
  else if (S.active && S.active.startedAt === kvActive.startedAt) {
    S.active.placeId = kvActive.placeId;
    if (kvActive.coins !== S.active.coins || kvActive.bills !== S.active.bills) writeActive();
  }
  else S.active = kvActive;
  await refreshProposal();
}

async function refreshProposal() {
  const auto = S.prefs.auto || {};
  if (!auto.enabled) { S.proposal = null; S.proposalKey = ''; return; }
  const last = S.sessPasses[S.sessPasses.length - 1];
  const skip = [...S.skip];
  if (S.active) skip.push(S.active.songId);
  const closing = !!S.session && isClosing({ sessionId: S.session.id, prefs: S.prefs, autoClosing: S.autoClosing });
  const key = [S.session?.id, S.sessPasses.length, last?.id, last?.songId, skip.join(','), S.autoClosing, closing,
    S.songs.map((s) => s.id).join(','), JSON.stringify(auto), S.prefs.sortLeastRecent].join('|');
  if (key === S.proposalKey && S.songs.some((s) => s.id === S.proposal)) return;
  S.proposalKey = key;
  try {
    let id = await proposeNext({ sessionId: S.session?.id ?? null, skip });
    if (!id && S.skip.length) { S.skip = []; id = await proposeNext({ sessionId: S.session?.id ?? null, skip: S.active ? [S.active.songId] : [] }); }
    // Filtro "Lo que llevo más sin tocar" con el automático puesto: la propuesta pasa a ser la que
    // más llevo sin tocar (sin apagar el automático ni empezar nada). Se respeta la apertura al
    // empezar la sesión, las excluidas de hoy y las de final (en el cierre manda el cierre).
    if (id && S.prefs.sortLeastRecent) {
      const today = dayKey(Date.now());
      id = leastRecentProposal(id, {
        songs: S.songs, sessionPasses: S.active ? [...S.sessPasses, S.active] : S.sessPasses,
        excluded: auto.excluded?.date === today ? auto.excluded.songIds || [] : [], skip, hasActive: !!S.active,
      });
    }
    S.proposal = id;
  } catch (e) {
    S.proposal = null;
  }
}

let reloadTimer = null;
function scheduleReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(async () => { await load(); renderAll(); }, 40);
}

async function writeActive() {
  localWrites++;
  try { await setKV('activePass', S.active ? { ...S.active, log: [...(S.active.log || [])] } : null); } catch (e) { localWrites--; throw e; }
}

const songById = (id) => S.songs.find((s) => s.id === id);

// ---------------------------------------------------------------------
// Acciones
// ---------------------------------------------------------------------

async function startPass(songId, origin = 'manual') {
  if (S.busy) return;
  S.busy = true;
  try {
    const song = songById(songId) || await get('songs', songId);
    if (!song) return;
    // Tocar en la lista justo la canción propuesta es aceptar la propuesta: no apaga el automático.
    if (origin === 'manual' && !S.requestNext && S.prefs.auto?.enabled && songId === S.proposal) origin = 'auto';
    if (S.active) {
      if (S.active.songId === songId) return;
      const ok = await confirmDialog('¿Parar ' + S.active.songName + ' y empezar ' + song.name + '?', { okText: 'Sí, cambiar' });
      if (!ok) return;
      await stopPass({ silent: true });
    }
    // Elegir tú la canción con el automático puesto lo apaga (las peticiones no cuentan).
    if (origin === 'manual' && !S.requestNext && S.prefs.auto?.enabled) {
      S.skip = [];
      await setAutoPrefs({ enabled: false });
      S.prefs = await getPrefs();
      toast('Modo automático apagado: has elegido tú la canción');
    }
    const session = await ensureSessionForPass();
    const sessPasses = await passesOfSession(session.id);
    const placeId = (await getCurrentPlaceId()) || session.placeId || null;
    if (S.requestNext) { origin = 'request'; S.requestNext = false; }
    S.active = buildActivePass({ song, session, sessionPasses: sessPasses, marginSec: S.prefs.marginSec, origin, placeId });
    S.skip = [];
    S.dockMin = false;
    await writeActive();
    emit('active-pass', S.active);
    emit('tuner-on');
    haptic(HAPTIC.start);
    await load();
    renderAll();
  } finally {
    S.busy = false;
  }
}

async function stopPass({ byTimer = false, silent = false } = {}) {
  const a = S.active;
  if (!a) return null;
  S.active = null;
  S.dockMin = false;
  finished.add(a.startedAt);
  const endedAt = byTimer ? a.endsAt : Date.now();
  const rec = await saveActivePass(a, endedAt);
  haptic(HAPTIC.end);
  if (!silent) toast('Guardado: ' + a.songName + ' · ' + people(a) + (people(a) === 1 ? ' persona' : ' personas'));
  await load();
  renderAll();
  const auto = S.prefs.auto || {};
  if (byTimer && auto.enabled && auto.autoStart && S.proposal) {
    setTimeout(() => { if (!S.active) startPass(S.proposal, 'auto'); }, 600);
  }
  return rec;
}

async function cancelPass() {
  const a = S.active;
  if (!a) return;
  const ok = await confirmDialog('¿Cancelar el pase de ' + a.songName + '? Se borra y no se guarda' +
    (people(a) ? ' (llevas ' + plural(people(a), 'persona') + ').' : '.'), { okText: 'Borrar pase', cancelText: 'Seguir', danger: true });
  if (!ok || S.active !== a) return;
  S.active = null;
  S.dockMin = false;
  finished.add(a.startedAt);
  await writeActive();
  emit('active-pass', null);
  haptic(HAPTIC.undo);
  toast('Pase cancelado');
  await load();
  renderAll();
}

function tap(kind, btn) {
  if (!S.active) return;
  tapActive(S.active, kind);
  haptic(kind === 'bill' ? HAPTIC.bill : HAPTIC.coin);
  updatePanel(kind);
  if (btn) {
    bump(btn, 'flash');
    const plus = h('span', { class: 'plus-one' }, '+1');
    btn.append(plus);
    setTimeout(() => plus.remove(), 700);
  }
  writeActive();
  emit('active-pass', S.active);
}

function undo() {
  if (!S.active) return;
  const kind = undoActive(S.active);
  if (!kind) { haptic(HAPTIC.error); return; }
  haptic(HAPTIC.undo);
  updatePanel(kind);
  writeActive();
  emit('active-pass', S.active);
}

// Suma una persona al pase anterior, sin abrir nada. En cola: dos toques rápidos no se pisan.
function addToPrev(pass, kind) {
  prevQueue = prevQueue.then(() => addToPrevNow(pass, kind)).catch((e) => toast('Error: ' + (e.message || e)));
  return prevQueue;
}
async function addToPrevNow(pass, kind) {
  const fresh = await get('passes', pass.id);
  if (!fresh) return;
  if (kind === 'bill') fresh.bills = (fresh.bills || 0) + 1; else fresh.coins = (fresh.coins || 0) + 1;
  haptic(kind === 'bill' ? HAPTIC.bill : HAPTIC.coin);
  S.bumpPrev = kind;
  await put('passes', fresh);
  toast('+1 ' + (kind === 'bill' ? '💵' : '🪙') + ' a ' + fresh.songName + ' (' + fresh.coins + ' 🪙 · ' + fresh.bills + ' 💵)');
}

async function toggleSession() {
  if (S.session) {
    const n = S.sessPasses.length + (S.active ? 1 : 0);
    const msg = S.active
      ? 'Hay un pase en marcha (' + S.active.songName + '): se guarda ahora. ¿Terminar la sesión?'
      : '¿Terminar la sesión? Llevas ' + fmtDur(Date.now() - S.session.startedAt) + ' y ' + plural(n, 'pase') + '.';
    if (!await confirmDialog(msg, { okText: 'Terminar' })) return;
    if (S.active) finished.add(S.active.startedAt);
    S.active = null;
    const s = await endSession();
    if (s) {
      const pp = (await passesOfSession(s.id)).reduce((a, p) => a + people(p), 0);
      toast('Sesión terminada · ' + fmtDur(s.endedAt - s.startedAt) + ' · ' + plural(pp, 'persona'));
    }
  } else {
    await startSession({ autoOpened: false });
    haptic(HAPTIC.start);
    // Con el automático puesto, "Empezar" ya pone la primera canción (y el afinador).
    if (S.prefs.auto?.enabled) {
      await load();
      if (S.proposal) { await startPass(S.proposal, 'auto'); return; }
    }
    toast('Sesión empezada');
  }
}

function pickPlace() {
  openPlacePicker({
    title: 'Dónde tocas',
    onPick: async (id) => {
      await setCurrentPlaceId(id);
      if (id) toast('Sitio: ' + (placePath(id, S.places) || 'nuevo'));
    },
  });
}

async function skipProposal() {
  if (!S.proposal) return;
  S.skip.push(S.proposal);
  haptic(20);
  S.proposalKey = '';
  await refreshProposal();
  renderAll();
}

async function toggleClosing() {
  if (!S.session) return;
  const on = S.autoClosing === S.session.id;
  await setKV('autoClosing', on ? null : S.session.id);
  toast(on ? 'Cierre quitado' : 'Vamos al cierre: tocan las de para el final');
}

// ---------------------------------------------------------------------
// Dibujo
// ---------------------------------------------------------------------

function sessionClockText(now = Date.now()) {
  return S.session ? fmtHMS(now - S.session.startedAt) : '0:00';
}

function renderSess() {
  const el = clear(R.sess);
  const s = S.session;
  R.clock = h('div', { class: 'sess-clock num' + (s ? '' : ' off') }, sessionClockText());
  el.append(
    h('div', { class: 'sess-top' },
      h('button', {
        class: 'sess-clock-btn', 'aria-label': s ? 'Editar sesión' : 'Sin sesión',
        onclick: () => { if (s) openSessionEditor(s.id); },
      },
      R.clock,
      h('div', { class: 'sess-label' }, s ? 'Sesión de ' + s.slot + ' · desde ' + fmtClock(s.startedAt) + (s.autoOpened ? ' (sola)' : '') : 'Sin sesión')),
      h('button', { class: 'btn sess-toggle ' + (s ? 'btn-danger' : 'btn-primary'), onclick: toggleSession }, s ? '■ Terminar' : '● Empezar')),
    h('div', { class: 'sess-actions' },
      h('button', {
        class: 'btn sess-place' + (S.placeId ? '' : ' empty'), onclick: pickPlace,
        'aria-label': S.placeId && S.places.get(S.placeId) ? 'Sitio: ' + placePath(S.placeId, S.places) + '. Cambiar sitio' : 'Elegir sitio',
      },
        h('span', { class: 'ico' }, '📍'), h('span', { class: 'txt' }, S.placeId && S.places.get(S.placeId) ? S.places.get(S.placeId).name : 'Elegir sitio')),
      h('button', {
        class: 'btn sess-note', 'aria-label': 'Apuntar una nota',
        onclick: () => openNoteEditor(null, { sessionId: S.session?.id ?? null, placeId: S.placeId }),
      }, h('span', { class: 'ico' }, '📝'), h('span', { class: 'txt' }, 'Nota'))),
  );
}

function recentPasses() {
  const list = S.session ? S.sessPasses : S.todayPasses;
  return [...list].sort((a, b) => b.startedAt - a.startedAt);
}

function renderStrip() {
  const el = clear(R.strip);
  const [prev, before] = recentPasses();
  const auto = S.prefs.auto || {};
  if (S.active) {
    el.append(h('div', { class: 'strip-row now' }, h('span', { class: 'strip-k' }, 'Ahora'), h('span', { class: 'strip-song' }, '▶ ' + S.active.songName),
      h('span', { class: 'strip-time num' }, fmtClock(S.active.startedAt))));
  }
  if (prev) {
    const cnt = h('span', { class: 'strip-cnt num' }, prev.coins + ' 🪙 · ' + prev.bills + ' 💵');
    el.append(h('div', { class: 'strip-row prev' },
      h('button', { class: 'strip-main', 'aria-label': 'Anterior: ' + prev.songName + ', ' + prev.coins + ' monedas y ' + prev.bills + ' billetes. Editar', onclick: () => openPassEditor(prev.id) },
        h('span', { class: 'strip-k' }, 'Anterior · ', h('span', { class: 'num' }, fmtClock(prev.startedAt))),
        h('span', { class: 'strip-song' }, prev.songName),
        cnt),
      h('button', { class: 'strip-add coin', 'aria-label': 'Sumar moneda al anterior', onclick: () => addToPrev(prev, 'coin') }, '🪙+'),
      h('button', { class: 'strip-add bill', 'aria-label': 'Sumar billete al anterior', onclick: () => addToPrev(prev, 'bill') }, '💵+')));
    if (S.bumpPrev) { const k = S.bumpPrev; requestAnimationFrame(() => { bump(cnt); bump(el.querySelector('.strip-add.' + k), 'flash'); }); }
  }
  if (before) {
    el.append(h('button', { class: 'strip-row before', onclick: () => openPassEditor(before.id) },
      h('span', { class: 'strip-k' }, 'Antes'), h('span', { class: 'strip-song' }, before.songName),
      h('span', { class: 'strip-time num' }, fmtClock(before.startedAt))));
  }
  if (!S.active && !prev) {
    el.append(h('div', { class: 'strip-row empty-row muted' }, S.session ? 'Aún no has tocado nada en esta sesión' : 'Toca una canción para empezar'));
  }
  if (auto.enabled && S.active) {
    const next = songById(S.proposal);
    el.append(h('div', { class: 'strip-row next' }, h('span', { class: 'strip-k' }, 'Siguiente'), h('span', { class: 'strip-song' }, next ? next.name : '–')));
  }
  el.append(h('div', { class: 'auto-switch' }, toggle(auto.enabled, (v) => { S.skip = []; setAutoPrefs({ enabled: v }); }, 'Modo automático')));
}

function renderTools() {
  const el = clear(R.tools);
  el.append(
    h('button', {
      class: 'chip' + (S.requestNext ? ' on' : ''), 'aria-pressed': S.requestNext ? 'true' : 'false',
      onclick: () => { S.requestNext = !S.requestNext; haptic(20); renderTools(); },
    }, S.requestNext ? '🙋 Petición: la siguiente' : '🙋 Petición'),
    h('button', {
      class: 'chip' + (S.prefs.sortLeastRecent ? ' on' : ''), 'aria-pressed': S.prefs.sortLeastRecent ? 'true' : 'false',
      onclick: () => setPrefs({ sortLeastRecent: !S.prefs.sortLeastRecent }),
    }, '⇅ Lo que llevo más sin tocar'),
  );
}

function renderList() {
  const el = clear(R.list);
  const stats = songStats(S.session ? S.sessPasses : S.todayPasses);
  const now = Date.now();
  if (!S.songs.length) { el.append(h('p', { class: 'empty' }, 'No hay canciones. Añádelas en Ajustes › Repertorio.')); return; }
  for (const s of sortSongs(S.songs, stats, S.prefs.sortLeastRecent)) {
    const st = stats.get(s.id);
    const v = activeVersion(s);
    const playing = S.active && S.active.songId === s.id;
    const isNext = S.prefs.auto?.enabled && S.proposal === s.id;
    el.append(h('button', {
      class: 'song-row' + (st ? ' played' : '') + (playing ? ' playing' : '') + (isNext ? ' next' : ''),
      'aria-label': (playing ? 'Sonando: ' : 'Tocar ') + s.name + (st ? ', ' + st.count + ' veces, ' + fmtAgo(st.last, now) : ''),
      onclick: () => startPass(s.id, 'manual'),
    },
    h('span', { class: 'song-name' }, s.name,
      s.isOpener ? h('span', { class: 'badge' }, 'apertura') : null,
      s.isCloser ? h('span', { class: 'badge' }, 'final') : null),
    h('span', { class: 'song-meta num' },
      playing ? 'sonando' : st ? st.count + '× · ' + fmtAgo(st.last, now) : (v ? fmtMMSS(v.durationSec) : ''))));
  }
}

function renderToday() {
  const el = clear(R.today);
  const nums = dayNumbers(S.todayPasses);
  const items = [
    ...S.todayPasses.map((p) => ({ t: p.startedAt, p })),
    ...S.todayNotes.map((n) => ({ t: n.at, n })),
  ].sort((a, b) => b.t - a.t);
  const pp = S.todayPasses.reduce((a, p) => a + people(p), 0);
  el.append(h('div', { class: 'section-title today-title' }, 'Hoy',
    S.todayPasses.length ? h('span', { class: 'today-sum' }, ' · ' + plural(S.todayPasses.length, 'pase') + ' · ' + plural(pp, 'persona')) : null));
  if (!items.length) { el.append(h('p', { class: 'empty' }, 'Aún no hay pases ni notas hoy.')); return; }
  for (const it of items) {
    if (it.p) {
      const p = it.p;
      const place = p.placeId && S.places.get(p.placeId) ? S.places.get(p.placeId).name : '';
      el.append(h('button', { class: 'mini mini-pass', onclick: () => openPassEditor(p.id) },
        h('span', { class: 'mini-num num' }, '#' + nums.get(p.id)),
        h('span', { class: 'mini-main' },
          h('span', { class: 'mini-song' }, p.songName, p.origin === 'request' ? ' 🙋' : p.origin === 'auto' ? ' 🤖' : ''),
          h('span', { class: 'mini-sub muted' }, fmtDate(p.startedAt) + ' · ' + fmtClock(p.startedAt) + '–' + fmtClock(p.endedAt) + (place ? ' · ' + place : '')),
          p.note ? h('span', { class: 'mini-text' }, p.note) : null),
        h('span', { class: 'mini-count' },
          h('span', { class: 'mini-people num' }, String(people(p))),
          h('span', { class: 'mini-cb num' }, p.coins + '🪙 ' + p.bills + '💵'))));
    } else {
      const n = it.n;
      el.append(h('button', { class: 'mini mini-note', onclick: () => openNoteEditor(n.id) },
        h('span', { class: 'mini-num' }, '📝'),
        h('span', { class: 'mini-main' },
          h('span', { class: 'mini-sub muted' }, fmtClock(n.at)),
          n.tags?.length ? h('span', { class: 'mini-tags' }, n.tags.map((t) => h('span', { class: 'tag' }, t))) : null,
          n.text ? h('span', { class: 'mini-text' }, n.text) : null)));
    }
  }
}

function buildPanel() {
  const a = S.active;
  const coinNum = h('span', { class: 'big-num num' }, String(a.coins));
  const billNum = h('span', { class: 'big-num num' }, String(a.bills));
  // Con texto, no solo el dibujo: cada toque es una persona que te da (con moneda o con billete).
  const coinBtn = h('button', { class: 'coin-btn', 'aria-label': 'Una persona con moneda' },
    h('span', { class: 'tap-label' }, h('b', {}, '1 persona'), ' · moneda'),
    h('span', { class: 'tap-main' }, h('span', { class: 'coin-ico' }, '🪙'), coinNum));
  const billBtn = h('button', { class: 'bill-btn', 'aria-label': 'Una persona con billete' },
    h('span', { class: 'tap-label' }, h('b', {}, '1 persona'), ' · billete'),
    h('span', { class: 'tap-main' }, h('span', { class: 'bill-ico' }, '💵'), billNum));
  coinBtn.addEventListener('click', () => tap('coin', coinBtn));
  billBtn.addEventListener('click', () => tap('bill', billBtn));
  const countdown = h('div', { class: 'countdown num' }, '');
  const recount = h('div', { class: 'recount num' }, '');
  const progress = h('div', { class: 'pass-progress' }, h('div', { class: 'pass-progress-bar' }));
  const prevSlot = h('div', { class: 'dock-prev-slot' });
  const el = h('div', { class: 'pass-panel' },
    h('div', { class: 'pass-head' },
      h('div', { class: 'pass-song' },
        h('div', { class: 'pass-name' }, a.songName),
        h('div', { class: 'pass-sub muted' }, (a.versionName ? a.versionName + ' · ' : '') + '#' + a.position + ' de la sesión' +
          (a.origin === 'request' ? ' · petición' : a.origin === 'auto' ? ' · automático' : ''))),
      countdown,
      minButton()),
    progress,
    prevSlot,
    h('div', { class: 'pass-ctrl' },
      h('button', { class: 'btn ctrl-undo', 'aria-label': 'Deshacer el último toque', onclick: undo }, '−'),
      recount,
      h('button', { class: 'btn ctrl-cancel', onclick: cancelPass }, 'Cancelar'),
      h('button', { class: 'btn btn-primary ctrl-stop', onclick: () => stopPass() }, '■ Parar')),
    h('div', { class: 'pass-tap' }, billBtn, coinBtn),
  );
  return { el, coinNum, billNum, countdown, recount, prevSlot, prevKey: '', bar: progress.firstChild };
}

// Minimizar el panel de abajo (pase o "Siguiente") para ver la lista y elegir otra canción.
function minButton() {
  const b = h('button', { class: 'btn dock-min' });
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    S.dockMin = !S.dockMin;
    applyDockMin();
  });
  paintMin(b);
  return b;
}

function paintMin(b) {
  b.textContent = S.dockMin ? '⌃' : '⌄';
  b.setAttribute('aria-label', S.dockMin ? 'Agrandar el panel' : 'Minimizar el panel y ver las canciones');
  b.setAttribute('aria-expanded', String(!S.dockMin));
}

function applyDockMin() {
  if (!R.dock) return;
  R.dock.classList.toggle('min', S.dockMin);
  for (const b of R.dock.querySelectorAll('.dock-min')) paintMin(b);
  emitDock();
}

// Avisa al afinador de si el panel de abajo se ve, si está minimizado y cuánto mide,
// para que el afinador ocupe justo el hueco que queda debajo.
let dockKey = '';
function emitDock() {
  const shown = !!R.dock && !R.dock.hidden;
  // Pantalla fija (panel arriba, afinador grande debajo) solo con una canción sonando; con el
  // panel de "Siguiente" se sigue viendo la sesión y la lista, y el afinador queda en franja.
  const big = shown && !!S.active && !S.dockMin;
  // Primero la clase (cambia la colocación del panel) y luego se mide.
  R.root?.classList.toggle('dock-big', big);
  const st = { shown, min: shown && !big, h: shown ? R.dock.offsetHeight : 0 };
  const key = st.shown + '|' + st.min + '|' + st.h;
  if (key !== dockKey) { dockKey = key; emit('dock', st); }
}

// Fila "Anterior" dentro del panel del pase: la franja de arriba queda tapada por el panel, y la
// spec pide poder sumar al pase anterior en los primeros segundos de la canción nueva.
function paintDockPrev() {
  if (!P) return;
  const prev = S.active ? [...S.sessPasses].filter((p) => p.sessionId === S.active.sessionId && p.startedAt < S.active.startedAt)
    .sort((a, b) => b.startedAt - a.startedAt)[0] : null;
  const key = prev ? prev.id + '|' + prev.songName + '|' + prev.coins + '|' + prev.bills : '';
  const bumpKind = S.bumpPrev;
  if (key === P.prevKey && !bumpKind) return;
  P.prevKey = key;
  clear(P.prevSlot);
  if (!prev) return;
  const cnt = h('span', { class: 'dock-prev-cnt num' }, prev.coins + ' 🪙 · ' + prev.bills + ' 💵');
  const row = h('div', { class: 'dock-prev' },
    h('span', { class: 'dock-prev-txt' }, h('span', { class: 'dock-prev-k' }, 'Anterior: '), h('span', { class: 'dock-prev-song' }, prev.songName), ' ', cnt),
    h('button', { class: 'strip-add coin dock-prev-add', 'aria-label': 'Sumar moneda al anterior: ' + prev.songName, onclick: () => addToPrev(prev, 'coin') }, '🪙+'),
    h('button', { class: 'strip-add bill dock-prev-add', 'aria-label': 'Sumar billete al anterior: ' + prev.songName, onclick: () => addToPrev(prev, 'bill') }, '💵+'));
  P.prevSlot.append(row);
  if (bumpKind) requestAnimationFrame(() => { bump(cnt); bump(row.querySelector('.dock-prev-add.' + bumpKind), 'flash'); });
}

function updatePanel(kind) {
  if (!P || !S.active) return;
  const a = S.active;
  P.coinNum.textContent = String(a.coins);
  P.billNum.textContent = String(a.bills);
  P.recount.textContent = a.coins + ' 🪙 · ' + a.bills + ' 💵';
  if (kind === 'coin') bump(P.coinNum);
  if (kind === 'bill') bump(P.billNum);
  if (kind) bump(P.recount);
}

function updateCountdown(now = Date.now()) {
  if (!P || !S.active) return;
  const left = Math.max(0, S.active.endsAt - now);
  P.countdown.textContent = fmtMMSS(Math.ceil(left / 1000));
  P.countdown.classList.toggle('ending', left < 20000);
  const total = S.active.endsAt - S.active.startedAt;
  P.bar.style.width = (total > 0 ? Math.min(100, 100 * (1 - left / total)) : 100) + '%';
}

function renderDock() {
  const auto = S.prefs.auto || {};
  if (S.active) {
    const key = 'pass:' + S.active.startedAt;
    if (key !== panelKey || !P) {
      panelKey = key;
      P = buildPanel();
      clear(R.dock).append(P.el);
    }
    R.dock.hidden = false;
    applyDockMin();
    emitDock();
    paintDockPrev();
    updatePanel(null);
    updateCountdown();
    return;
  }
  P = null;
  panelKey = '';
  clear(R.dock);
  if (!auto.enabled) { R.dock.hidden = true; applyDockMin(); emitDock(); return; }
  R.dock.hidden = false;
  applyDockMin();
  emitDock();
  const next = songById(S.proposal);
  const closing = !!S.session && isClosing({ sessionId: S.session.id, prefs: S.prefs, autoClosing: S.autoClosing });
  S.closingShown = closing;
  R.dock.append(h('div', { class: 'auto-panel' },
    h('div', { class: 'auto-top' },
      h('div', { class: 'auto-next' }, h('span', { class: 'auto-k' }, 'Siguiente'), h('span', { class: 'auto-song' }, next ? next.name : 'Nada que proponer')),
      minButton()),
    h('button', { class: 'btn btn-primary auto-go', disabled: !next, onclick: () => next && startPass(next.id, 'auto') }, '▶ Siguiente'),
    h('div', { class: 'auto-row' },
      h('button', { class: 'btn', disabled: !next, onclick: skipProposal }, '⤼ Saltar'),
      S.session ? h('button', { class: 'btn' + (closing ? ' on-closing' : ''), onclick: toggleClosing }, closing ? '✓ Cerrando' : 'Ir al cierre') : null)));
}

function renderAll() {
  if (!R.root) return;
  renderSess();
  renderStrip();
  renderTools();
  renderList();
  renderToday();
  renderDock();
  S.bumpPrev = null; // la animación del toque en "Anterior" ya se ha pintado (franja y panel)
}

// ---------------------------------------------------------------------
// Reloj
// ---------------------------------------------------------------------

// Lo llama el reloj común de app.js (evento 'tick' cada 250 ms), el mismo que el cronómetro de la barra.
function tick(now = Date.now()) {
  if (R.clock) R.clock.textContent = sessionClockText(now);
  if (S.active) {
    updateCountdown(now);
    if (now >= S.active.endsAt && !S.busy) stopPass({ byTimer: true });
  }
  const minute = Math.floor(now / 60000);
  if (minute !== S.lastMinute) {
    S.lastMinute = minute;
    if (R.list) renderList();
    // El cierre por hora empieza solo: refresca el botón "Ir al cierre" / "✓ Cerrando" y también la
    // propuesta (en el cierre tocan las de final; refreshProposal lleva el cierre en su clave).
    if (!S.active && S.prefs?.auto?.enabled && S.session
      && isClosing({ sessionId: S.session.id, prefs: S.prefs, autoClosing: S.autoClosing }) !== !!S.closingShown) {
      S.closingShown = !S.closingShown;
      scheduleReload();
    }
  }
  if (now - S.lastAutoCheck > 60000) {
    S.lastAutoCheck = now;
    checkAutoClose().then((closed) => { if (closed) toast('Sesión cerrada sola tras ' + S.prefs.autoCloseMin + ' min sin pases'); }).catch(() => {});
  }
}

// ---------------------------------------------------------------------
// Montaje
// ---------------------------------------------------------------------

export async function mountPlay(el) {
  clear(el);
  R = {
    root: h('div', { class: 'play' }),
    sess: h('div', { class: 'sess-bar' }),
    strip: h('div', { class: 'strip' }),
    tools: h('div', { class: 'song-tools chips' }),
    list: h('div', { class: 'song-list' }),
    today: h('div', { class: 'today' }),
    dock: h('div', { class: 'dock', hidden: true }),
  };
  R.root.append(R.sess, R.strip, R.tools, R.list, R.today, R.dock);
  el.append(R.root);
  if ('ResizeObserver' in window) new ResizeObserver(() => requestAnimationFrame(emitDock)).observe(R.dock);

  // Pase que quedó en marcha al cerrar la app: si ya acabó, se guarda con su hora de fin.
  const pending = await getKV('activePass', null);
  if (pending && Date.now() >= pending.endsAt) {
    finished.add(pending.startedAt);
    await saveActivePass(pending, pending.endsAt);
    toast('Guardado el pase de ' + pending.songName + ' que quedó en marcha');
  }
  const closed = await checkAutoClose();
  if (closed) toast('La sesión anterior se cerró sola a las ' + fmtClock(closed.endedAt));
  S.lastAutoCheck = Date.now();

  await load();
  renderAll();
  if (S.active) emit('active-pass', S.active);

  on('change', (c) => {
    if (c.store === 'kv' && c.id === 'activePass' && localWrites > 0) { localWrites--; return; }
    if (c.store === 'kv' && c.id === 'prefs') return; // llega también como 'prefs'
    scheduleReload();
  });
  on('prefs', () => { S.proposalKey = ''; scheduleReload(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { tick(); scheduleReload(); } });
  on('tick', (now) => tick(now));
}
