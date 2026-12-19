// Editores de pase, nota y sesión. Los usan Tocar, Pases y Caja.
import { get, put, del, getSongs, getPrefs, getKV, setKV, passesOfSession, getAll, putMany, passesBetween } from './db.js';
import { people, placePath, activeVersion, slotFor, dayNumbers, dayKey, dayRange, ORIGIN_LABEL, overnightEnd } from './model.js';
import {
  h, clear, openSheet, toast, confirmDialog, stepper, segmented, fmtDay, fmtClock, fmtDur,
  toDateInput, toTimeInput, fromDateTimeInputs, haptic, HAPTIC, plural,
} from './ui.js';
import { emit } from './bus.js';
import { moneyIcon, cbNodes } from './icons.js';
import { openPlacePicker, getPlacesMap, getCurrentPlaceId } from './places.js';
import { tagChips, sessionForNewNote } from './notes.js';
import { renumberSession, overlapsOther } from './session.js';
import { closingSessionId } from './auto.js';

function field(label, ...kids) {
  return h('div', { class: 'field' }, h('span', { class: 'field-label' }, label), ...kids);
}

// Botón de sitio dentro de un editor. state.placeId se cambia en sitio.
function placeField(state, map, label = 'Sitio') {
  const btn = h('button', { class: 'btn btn-block place-field' });
  const paint = () => { btn.textContent = '📍 ' + (state.placeId ? placePath(state.placeId, map) || 'Sitio borrado' : 'Sin sitio'); };
  paint();
  btn.addEventListener('click', () => openPlacePicker({
    allowNone: true,
    onPick: async (id) => {
      state.placeId = id;
      const fresh = await getPlacesMap();
      for (const [k, v] of fresh) map.set(k, v);
      paint();
    },
  }));
  return field(label, btn);
}

// Horas de inicio y fin a partir de una fecha. Si el fin cae pasada la medianoche (23:50-00:20),
// es del día siguiente (model.overnightEnd); si no, y queda antes del inicio, end < start:
// quien llama avisa y no guarda.
function timesFrom(dateStr, startStr, endStr) {
  const start = fromDateTimeInputs(dateStr, startStr);
  if (!endStr) return { start, end: null };
  const end = overnightEnd(start, fromDateTimeInputs(dateStr, endStr));
  return { start, end };
}

// Conserva los segundos originales si no se ha tocado la hora.
function keepSeconds(orig, edited) {
  if (orig == null || edited == null) return edited;
  return Math.floor(orig / 60000) === Math.floor(edited / 60000) ? orig : edited;
}

// =====================================================================
// Pase
// =====================================================================
export async function openPassEditor(passId) {
  const pass = await get('passes', passId);
  if (!pass) { toast('Ese pase ya no existe'); return; }
  const [songsActive, allSongs, map] = await Promise.all([getSongs(), getSongs({ includeArchived: true }), getPlacesMap()]);
  const [from, to] = dayRange(dayKey(pass.startedAt));
  const nums = dayNumbers(await passesBetween(from, to));
  const st = { ...pass };

  const total = h('div', { class: 'ed-total num' });
  const paintTotal = () => { clear(total).append(plural(people(st), 'persona') + ' · ', ...cbNodes(st.coins, st.bills)); };
  paintTotal();

  const songSel = h('select', { class: 'input' });
  const list = [...songsActive];
  if (!list.some((s) => s.id === st.songId)) {
    const s = allSongs.find((x) => x.id === st.songId);
    list.unshift(s || { id: st.songId, name: st.songName });
  }
  for (const s of list) songSel.append(h('option', { value: s.id, selected: s.id === st.songId }, s.name));

  const date = h('input', { class: 'input', type: 'date', value: toDateInput(st.startedAt) });
  const tStart = h('input', { class: 'input', type: 'time', value: toTimeInput(st.startedAt) });
  const tEnd = h('input', { class: 'input', type: 'time', value: st.endedAt ? toTimeInput(st.endedAt) : '' });
  const note = h('textarea', { class: 'input', rows: 3, placeholder: 'Nota de este pase', value: st.note || '' });

  const body = h('div', { class: 'editor' },
    total,
    h('div', { class: 'ed-steppers' },
      field([moneyIcon('coin'), ' Monedas'], stepper(st.coins, (n) => { st.coins = n; paintTotal(); }, { label: 'monedas' })),
      field([moneyIcon('bill'), ' Billetes'], stepper(st.bills, (n) => { st.bills = n; paintTotal(); }, { label: 'billetes' }))),
    field('Canción', songSel),
    st.versionName ? h('p', { class: 'muted small' }, 'Acompañamiento: ' + st.versionName + (st.durationSec ? ' · ' + Math.floor(st.durationSec / 60) + ':' + String(st.durationSec % 60).padStart(2, '0') : '')) : null,
    field('Día', date),
    h('div', { class: 'row' }, h('div', { class: 'grow' }, field('Empieza', tStart)), h('div', { class: 'grow' }, field('Termina', tEnd))),
    placeField(st, map),
    field('Origen', segmented(Object.entries(ORIGIN_LABEL).map(([value, label]) => ({ value, label })), st.origin || 'manual', (v) => { st.origin = v; })),
    field('Nota', note),
  );

  const save = async () => {
    if (songSel.value !== pass.songId) {
      const s = allSongs.find((x) => x.id === songSel.value);
      if (s) {
        const v = activeVersion(s);
        Object.assign(st, { songId: s.id, songName: s.name, versionId: v?.id ?? null, versionName: v?.name ?? '', durationSec: v?.durationSec ?? st.durationSec });
      }
    }
    const { start, end } = timesFrom(date.value || toDateInput(st.startedAt), tStart.value || toTimeInput(st.startedAt), tEnd.value);
    if (end != null && end < start) { haptic(HAPTIC.error); toast('La hora de fin es anterior a la de inicio'); return; }
    st.startedAt = keepSeconds(pass.startedAt, start);
    st.endedAt = keepSeconds(pass.endedAt, end ?? pass.endedAt);
    st.note = note.value.trim();
    await put('passes', st);
    await renumberSession(st.sessionId);
    haptic(30);
    toast('Pase guardado');
    sheet.close();
  };

  const remove = async () => {
    if (!await confirmDialog('¿Borrar el pase de ' + pass.songName + '? No se puede deshacer.', { okText: 'Borrar', danger: true })) return;
    await del('passes', pass.id);
    await renumberSession(pass.sessionId);
    toast('Pase borrado');
    sheet.close();
  };

  const n = nums.get(pass.id);
  const sheet = openSheet({
    title: (n ? '#' + n + ' · ' : '') + pass.songName + ' · ' + fmtDay(pass.startedAt) + ' ' + fmtClock(pass.startedAt),
    body,
    full: true,
    actions: [
      h('button', { class: 'btn btn-danger', onclick: remove }, 'Borrar'),
      h('button', { class: 'btn btn-primary', onclick: save }, 'Guardar'),
    ],
  });
  return sheet;
}

// =====================================================================
// Nota
// =====================================================================
export async function openNoteEditor(noteId = null, { sessionId, placeId } = {}) {
  const prefs = await getPrefs();
  const map = await getPlacesMap();
  let note = noteId ? await get('notes', noteId) : null;
  if (noteId && !note) { toast('Esa nota ya no existe'); return; }
  const isNew = !note;
  if (isNew) {
    note = {
      at: Date.now(),
      sessionId: sessionId !== undefined ? sessionId : await sessionForNewNote(),
      placeId: placeId !== undefined ? placeId : await getCurrentPlaceId(),
      text: '', tags: [],
    };
    if (!note.sessionId) note.sessionId = await sessionForNewNote();
  }
  const st = { ...note };
  const selected = new Set(note.tags || []);
  const text = h('textarea', { class: 'input', rows: 4, placeholder: 'Qué ha pasado (por ejemplo: llovió y me fui a la mitad)', value: st.text || '' });
  const date = h('input', { class: 'input', type: 'date', value: toDateInput(st.at) });
  const time = h('input', { class: 'input', type: 'time', value: toTimeInput(st.at) });

  const when = h('div', { class: 'row' }, h('div', { class: 'grow' }, field('Día', date)), h('div', { class: 'grow' }, field('Hora', time)));
  const body = h('div', { class: 'editor' },
    field('Etiquetas', tagChips(prefs.tags, selected)),
    field('Texto', text),
    isNew ? null : when,
    placeField(st, map),
  );

  const save = async () => {
    st.text = text.value.trim();
    st.tags = [...selected];
    if (!st.text && !st.tags.length) {
      if (isNew) { toast('Nota vacía: no se guarda'); sheet.close(); return; }
    }
    if (!isNew) st.at = keepSeconds(note.at, fromDateTimeInputs(date.value || toDateInput(note.at), time.value || toTimeInput(note.at)));
    await put('notes', st);
    haptic(30);
    toast(isNew ? 'Nota guardada' : 'Nota cambiada');
    sheet.close();
  };
  const remove = async () => {
    if (!await confirmDialog('¿Borrar esta nota?', { okText: 'Borrar', danger: true })) return;
    await del('notes', note.id);
    toast('Nota borrada');
    sheet.close();
  };

  const sheet = openSheet({
    title: isNew ? 'Nota · ' + fmtClock(st.at) : 'Nota · ' + fmtDay(st.at) + ' ' + fmtClock(st.at),
    body,
    full: true,
    actions: [
      isNew ? h('button', { class: 'btn', onclick: () => sheet.close() }, 'Cancelar') : h('button', { class: 'btn btn-danger', onclick: remove }, 'Borrar'),
      h('button', { class: 'btn btn-primary', onclick: save }, 'Guardar'),
    ],
  });
  return sheet;
}

// =====================================================================
// Sesión
// =====================================================================
export async function openSessionEditor(sessionId) {
  const s = await get('sessions', sessionId);
  if (!s) { toast('Esa sesión ya no existe'); return; }
  const prefs = await getPrefs();
  const map = await getPlacesMap();
  const passes = await passesOfSession(s.id);
  const st = { ...s };

  const date = h('input', { class: 'input', type: 'date', value: toDateInput(s.startedAt) });
  const tStart = h('input', { class: 'input', type: 'time', value: toTimeInput(s.startedAt) });
  const tEnd = h('input', { class: 'input', type: 'time', value: s.endedAt ? toTimeInput(s.endedAt) : '' });
  const pp = passes.reduce((a, p) => a + people(p), 0);

  const body = h('div', { class: 'editor' },
    h('div', { class: 'ed-total' }, plural(passes.length, 'pase') + ' · ' + plural(pp, 'persona') + (s.endedAt ? ' · ' + fmtDur(s.endedAt - s.startedAt) : ' · en marcha')),
    field('Día', date),
    h('div', { class: 'row' },
      h('div', { class: 'grow' }, field('Empieza', tStart)),
      h('div', { class: 'grow' }, field(s.endedAt ? 'Termina' : 'Termina (vacío = sigue)', tEnd))),
    placeField(st, map, 'Sitio al empezar'),
    h('p', { class: 'muted small' }, 'Cambiar el sitio aquí no cambia el de cada pase: eso se cambia en cada pase.'),
  );

  const save = async () => {
    const { start, end } = timesFrom(date.value || toDateInput(s.startedAt), tStart.value || toTimeInput(s.startedAt), tEnd.value);
    if (end == null && s.endedAt) { toast('Pon la hora de fin'); return; }
    if (end != null && end < start) { haptic(HAPTIC.error); toast('La hora de fin es anterior a la de inicio'); return; }
    st.startedAt = keepSeconds(s.startedAt, start);
    st.endedAt = end == null ? null : keepSeconds(s.endedAt, end);
    const clash = overlapsOther(st, await getAll('sessions'));
    if (clash) {
      haptic(HAPTIC.error);
      toast('Se solapa con la sesión de ' + clash.slot + ' de ' + fmtClock(clash.startedAt) + ' a ' + (clash.endedAt ? fmtClock(clash.endedAt) : 'ahora'));
      return;
    }
    st.slot = slotFor(st.startedAt, prefs);
    await put('sessions', st);
    toast('Sesión guardada');
    sheet.close();
  };

  const remove = async () => {
    const msg = '¿Borrar la sesión' + (passes.length ? (passes.length === 1 ? ' y su pase' : ' y sus ' + passes.length + ' pases') : '') + '? Las notas y la caja se quedan, pero sin sesión. No se puede deshacer.';
    if (!await confirmDialog(msg, { okText: 'Borrar', danger: true })) return;
    const a = await getKV('activePass', null);
    if (a && a.sessionId === s.id) { await setKV('activePass', null); emit('active-pass', null); }
    for (const p of passes) await del('passes', p.id);
    for (const store of ['notes', 'counts']) {
      const rel = (await getAll(store)).filter((r) => r.sessionId === s.id);
      if (rel.length) await putMany(store, rel.map((r) => ({ ...r, sessionId: null })));
    }
    if (closingSessionId(await getKV('autoClosing', null)) === s.id) await setKV('autoClosing', null);
    await del('sessions', s.id);
    toast('Sesión borrada');
    sheet.close();
  };

  const sheet = openSheet({
    title: 'Sesión · ' + fmtDay(s.startedAt) + ' · ' + s.slot,
    body,
    full: true,
    actions: [
      h('button', { class: 'btn btn-danger', onclick: remove }, 'Borrar'),
      h('button', { class: 'btn btn-primary', onclick: save }, 'Guardar'),
    ],
  });
  return sheet;
}

