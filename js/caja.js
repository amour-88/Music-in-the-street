// Pestaña Caja: botón "Contar caja", editor de recuento y calendario de lo ganado.
import {
  h, clear, openSheet, confirmDialog, stepper, segmented, toast, haptic, HAPTIC,
  fmtEuro, fmtClock, fmtDur, fmtNum, fmtDate, toDateInput,
} from './ui.js';
import { get, put, del, sessionsBetween, passesOfSession, byKey } from './db.js';
import { BILLS, COINS, SLOTS, countTotals, dayKey, dayRange, denomLabel, sessionDurationMs } from './model.js';
import { mountCalendar, countRates, parseHours, parseEuroToCents, cap } from './calendar.js';

export async function mountCaja(el) {
  clear(el);
  el.append(h('button', {
    class: 'btn btn-primary btn-block caja-count-btn',
    onclick: () => openCountEditor({ date: dayKey(Date.now()) }),
  }, h('span', { class: 'caja-count-ico', 'aria-hidden': 'true' }, '💶'), 'Contar caja'));
  const cal = h('div', { class: 'caja-cal' });
  el.append(cal);
  await mountCalendar(cal);
}

// ---------- Foto ----------

// Reduce una imagen a máx. `max` px de lado y la devuelve como JPEG.
export async function shrinkImage(file, max = 1600, quality = 0.85) {
  let src; let w; let hgt; let cleanup = () => {};
  try {
    src = await createImageBitmap(file, { imageOrientation: 'from-image' });
    w = src.width; hgt = src.height;
    cleanup = () => src.close?.();
  } catch (e) {
    const url = URL.createObjectURL(file);
    src = await new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => rej(new Error('No se pudo leer la imagen'));
      img.src = url;
    });
    w = src.naturalWidth; hgt = src.naturalHeight;
    cleanup = () => URL.revokeObjectURL(url);
  }
  const scale = Math.min(1, max / Math.max(w, hgt));
  const cw = Math.round(w * scale); const ch = Math.round(hgt * scale);
  const canvas = document.createElement('canvas');
  canvas.width = cw; canvas.height = ch;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(src, 0, 0, cw, ch);
  cleanup();
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality));
  if (!blob) throw new Error('No se pudo guardar la foto');
  return blob;
}

export function openPhotoViewer(blob) {
  const url = URL.createObjectURL(blob);
  openSheet({
    title: 'Foto', full: true,
    body: h('div', { class: 'photo-view' }, h('img', { src: url, alt: 'Foto del recuento' })),
    onClose: () => URL.revokeObjectURL(url),
  });
}

// ---------- Editor de recuento ----------

function sessionLabel(s) {
  return cap(s.slot || '') + ' · ' + fmtClock(s.startedAt) + '–' + (s.endedAt ? fmtClock(s.endedAt) : 'en marcha') + ' · ' + fmtDur(sessionDurationMs(s));
}

// openCountEditor({id}) edita; openCountEditor({date, sessionId}) crea uno nuevo.
export async function openCountEditor({ id = null, date = null, sessionId } = {}) {
  const existing = id ? await get('counts', id) : null;
  if (id && !existing) { toast('Ese recuento ya no existe'); return; }

  const c = existing
    ? { ...existing, units: { ...(existing.units || {}) } }
    : { date: date || dayKey(Date.now()), sessionId: null, slot: null, manualHours: null, units: {}, manualTotalCents: null, note: '', photo: null };
  let mode = existing && countTotals(existing).manual ? 'total' : 'desglose';
  let sessions = [];
  let passes = [];
  let photoUrl = null;
  let saving = false;

  const body = h('div', { class: 'count' });
  const totalsBar = h('div', { class: 'count-totals' });
  const ratesBox = h('div', { class: 'count-rates' });
  const sessBox = h('div', { class: 'count-sessions' });
  const manualBox = h('div', { class: 'count-manual' });
  const breakdownBox = h('div', { class: 'count-breakdown' });
  const totalBox = h('div', { class: 'count-onlytotal' });
  const photoBox = h('div', { class: 'count-photo' });

  // Fecha
  const dateInput = h('input', { class: 'input', type: 'date', value: c.date, max: toDateInput(Date.now()) });
  dateInput.addEventListener('change', async () => {
    if (!dateInput.value) { dateInput.value = c.date; return; }
    c.date = dateInput.value;
    c.sessionId = null;
    await loadSessions(true);
  });

  async function loadSessions(pickDefault) {
    const [s, e] = dayRange(c.date);
    sessions = await sessionsBetween(s, e);
    if (pickDefault) {
      // Propone la última sesión del día que aún no tiene recuento (la que está en marcha cuenta);
      // si todas lo tienen, la última, que ya avisa con "Ya tiene recuento".
      const counted = new Set((await byKey('counts', 'date', c.date)).filter((x) => x.sessionId).map((x) => x.sessionId));
      const byStart = [...sessions].sort((a, b) => a.startedAt - b.startedAt);
      const free = byStart.filter((x) => !counted.has(x.id));
      const last = (free.length ? free : byStart)[(free.length ? free : byStart).length - 1];
      c.sessionId = last ? last.id : null;
    }
    if (c.sessionId && !sessions.some((x) => x.id === c.sessionId)) {
      // Sesión enlazada de otro día (o borrada): la añadimos para no perderla.
      const other = await get('sessions', c.sessionId);
      if (other) sessions.push(other); else c.sessionId = null;
    }
    await loadPasses();
    renderSessions();
  }

  async function loadPasses() {
    passes = c.sessionId ? await passesOfSession(c.sessionId) : [];
    renderRates();
  }

  let sessSeq = 0;
  async function renderSessions() {
    const my = ++sessSeq;
    const others = c.id || existing?.id;
    const countsOfDay = await byKey('counts', 'date', c.date);
    // Dos dibujos seguidos (dos toques rápidos) no deben duplicar la lista: vale solo el último,
    // y se vacía después de esperar a la base de datos.
    if (my !== sessSeq) return;
    clear(sessBox);
    const taken = new Set(countsOfDay.filter((x) => x.id !== others && x.sessionId).map((x) => x.sessionId));
    for (const s of sessions) {
      sessBox.append(h('button', {
        class: 'count-opt' + (c.sessionId === s.id ? ' on' : ''), 'aria-pressed': c.sessionId === s.id ? 'true' : 'false',
        onclick: async () => { c.sessionId = s.id; c.slot = s.slot; renderSessions(); await loadPasses(); },
      },
      h('span', { class: 'count-opt-main' }, sessionLabel(s)),
      taken.has(s.id) ? h('span', { class: 'small count-opt-warn' }, 'Ya tiene recuento') : null,
      dayKey(s.startedAt) !== c.date ? h('span', { class: 'small muted' }, fmtDate(s.startedAt)) : null));
    }
    if (!sessions.length) sessBox.append(h('p', { class: 'small muted' }, 'No hay sesiones registradas ese día.'));
    sessBox.append(h('button', {
      class: 'count-opt' + (!c.sessionId ? ' on' : ''), 'aria-pressed': !c.sessionId ? 'true' : 'false',
      onclick: async () => { c.sessionId = null; renderSessions(); await loadPasses(); },
    }, h('span', { class: 'count-opt-main' }, 'Sin sesión registrada')));
    renderManual();
  }

  function renderManual() {
    clear(manualBox);
    if (c.sessionId) return;
    if (!c.slot) c.slot = 'mañana';
    const hours = h('input', {
      class: 'input count-hours', type: 'text', inputmode: 'decimal', placeholder: 'por ejemplo 1,5',
      value: c.manualHours ? fmtNum(c.manualHours, c.manualHours % 1 ? 2 : 0) : '',
    });
    hours.addEventListener('input', () => { c.manualHours = parseHours(hours.value) || null; renderRates(); });
    manualBox.append(
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Franja'),
        segmented(SLOTS.map((s) => ({ value: s, label: cap(s) })), c.slot, (v) => { c.slot = v; })),
      h('div', { class: 'field' }, h('label', {}, 'Horas tocadas'), hours),
    );
  }

  // Desglose: una fila por billete y moneda
  const subEls = {};
  function denomRow(den) {
    const sub = h('span', { class: 'count-sub num' }, '');
    subEls[den] = sub;
    const st = stepper(Number(c.units[den] || 0), (n) => {
      if (n) c.units[den] = n; else delete c.units[den];
      updateTotals();
    }, { label: denomLabel(den) });
    return h('div', { class: 'count-row' + (den >= 500 ? ' is-bill' : ' is-coin') },
      h('span', { class: 'count-den' }, denomLabel(den)), st, sub);
  }
  breakdownBox.append(
    h('h3', { class: 'section-title' }, 'Billetes'), ...BILLS.map(denomRow),
    h('h3', { class: 'section-title' }, 'Monedas'), ...COINS.map(denomRow));

  const manualTotal = h('input', {
    class: 'input count-bigtotal num', type: 'text', inputmode: 'decimal', placeholder: '0,00',
    value: c.manualTotalCents ? fmtEuro(c.manualTotalCents, { symbol: false }) : '',
    'aria-label': 'Total en euros',
  });
  manualTotal.addEventListener('input', () => { c.manualTotalCents = parseEuroToCents(manualTotal.value); updateTotals(); });
  totalBox.append(
    h('div', { class: 'field' }, h('label', {}, 'Total en euros'), manualTotal),
    h('p', { class: 'small muted' }, 'Para los días que tienes apuntados en papel solo con el total.'));

  function current() {
    return mode === 'total'
      ? { ...c, units: {}, manualTotalCents: c.manualTotalCents || 0 }
      : { ...c, manualTotalCents: null };
  }

  function updateTotals() {
    for (const den of [...BILLS, ...COINS]) subEls[den].textContent = c.units[den] ? fmtEuro(c.units[den] * den) : '';
    const t = countTotals(current());
    clear(totalsBar);
    if (mode === 'desglose') {
      totalsBar.append(
        h('div', { class: 'count-tot' }, h('span', { class: 'small muted' }, 'Billetes'), h('span', { class: 'num' }, fmtEuro(t.bills))),
        h('div', { class: 'count-tot' }, h('span', { class: 'small muted' }, 'Monedas'), h('span', { class: 'num' }, fmtEuro(t.coins))));
    }
    totalsBar.append(h('div', { class: 'count-tot count-tot-all' }, h('span', { class: 'small muted' }, 'Total'), h('span', { class: 'num' }, fmtEuro(t.total))));
    renderRates();
  }

  function renderRates() {
    clear(ratesBox);
    const s = c.sessionId ? sessions.find((x) => x.id === c.sessionId) : null;
    const r = countRates(current(), s, passes);
    if (!r.total || (!s && !r.hoursMs)) return;
    const item = (v, l) => h('div', { class: 'count-rate' }, h('span', { class: 'num' }, v), h('span', { class: 'small muted' }, l));
    ratesBox.append(item(r.perHour == null ? '–' : fmtEuro(r.perHour), 'por hora'));
    if (s) {
      ratesBox.append(
        item(r.perPerson == null ? '–' : fmtEuro(r.perPerson), 'por persona'),
        item(r.perPass == null ? '–' : fmtEuro(r.perPass), 'por pase'));
      ratesBox.append(h('p', { class: 'small muted count-rates-note' },
        r.passes + (r.passes === 1 ? ' pase' : ' pases') + ' · ' + r.people + (r.people === 1 ? ' persona' : ' personas') + ' · ' + r.bills + (r.bills === 1 ? ' billete' : ' billetes')));
    }
  }

  const modeSeg = segmented([{ value: 'desglose', label: 'Desglose' }, { value: 'total', label: 'Solo total' }], mode, (v) => {
    mode = v; breakdownBox.hidden = v !== 'desglose'; totalBox.hidden = v !== 'total'; updateTotals();
  });
  breakdownBox.hidden = mode !== 'desglose';
  totalBox.hidden = mode !== 'total';

  // Nota
  const note = h('textarea', { class: 'input', rows: 3, placeholder: 'Opcional', value: c.note || '' });
  note.addEventListener('input', () => { c.note = note.value; });

  // Foto
  const fileInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    fileInput.value = '';
    if (!f) return;
    try {
      c.photo = await shrinkImage(f, 1600);
      renderPhoto();
    } catch (e) { toast(e.message || 'No se pudo leer la foto'); }
  });
  function renderPhoto() {
    clear(photoBox);
    if (photoUrl) { URL.revokeObjectURL(photoUrl); photoUrl = null; }
    photoBox.append(fileInput);
    if (c.photo instanceof Blob) {
      photoUrl = URL.createObjectURL(c.photo);
      const blob = c.photo;
      photoBox.append(h('div', { class: 'row' },
        h('button', { class: 'count-thumb big', 'aria-label': 'Ver foto en grande', onclick: () => openPhotoViewer(blob) }, h('img', { src: photoUrl, alt: 'Foto del recuento' })),
        h('div', { class: 'stack grow' },
          h('button', { class: 'btn', onclick: () => fileInput.click() }, 'Cambiar foto'),
          h('button', { class: 'btn btn-ghost', onclick: () => { c.photo = null; renderPhoto(); } }, 'Quitar foto'))));
    } else {
      photoBox.append(h('button', { class: 'btn btn-block', onclick: () => fileInput.click() }, '📷 Añadir foto'));
    }
  }

  body.append(
    totalsBar,
    h('div', { class: 'field' }, h('label', {}, 'Fecha'), dateInput),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Sesión'), sessBox),
    manualBox,
    ratesBox,
    h('div', { class: 'field' }, modeSeg),
    breakdownBox,
    totalBox,
    h('div', { class: 'field' }, h('label', {}, 'Nota'), note),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Foto (opcional)'), photoBox),
  );

  async function save() {
    if (saving) return;
    const obj = current();
    const t = countTotals(obj);
    if (!t.total && !(await confirmDialog('El recuento está a 0 €. ¿Guardarlo igualmente?', { okText: 'Guardar' }))) return;
    saving = true;
    const s = obj.sessionId ? sessions.find((x) => x.id === obj.sessionId) : null;
    const rec = {
      id: obj.id,
      date: obj.date,
      sessionId: obj.sessionId || null,
      slot: s ? s.slot : (obj.slot || null),
      manualHours: s ? null : (obj.manualHours || null),
      units: mode === 'total' ? {} : obj.units,
      manualTotalCents: mode === 'total' ? (obj.manualTotalCents || 0) : null,
      note: (obj.note || '').trim(),
      photo: obj.photo instanceof Blob ? obj.photo : null,
      createdAt: obj.createdAt || Date.now(),
    };
    if (!rec.id) delete rec.id;
    try {
      await put('counts', rec);
      haptic(HAPTIC.end);
      toast('Recuento guardado: ' + fmtEuro(t.total));
      sheet.close();
    } catch (e) {
      saving = false;
      toast('No se pudo guardar: ' + (e.message || e));
    }
  }

  async function remove() {
    if (!(await confirmDialog('¿Borrar este recuento de ' + fmtEuro(countTotals(existing).total) + '? No se puede deshacer.', { okText: 'Borrar', danger: true }))) return;
    await del('counts', existing.id);
    toast('Recuento borrado');
    sheet.close();
  }

  const actions = [];
  if (existing) actions.push(h('button', { class: 'btn btn-danger', onclick: remove }, 'Borrar'));
  actions.push(h('button', { class: 'btn btn-primary', onclick: save }, 'Guardar'));

  const sheet = openSheet({
    title: existing ? 'Editar recuento' : 'Contar caja',
    body, actions, full: true,
    onClose: () => { if (photoUrl) URL.revokeObjectURL(photoUrl); },
  });

  updateTotals();
  renderPhoto();
  if (!existing && sessionId !== undefined) c.sessionId = sessionId;
  await loadSessions(!existing && sessionId === undefined);
  const linked = sessions.find((x) => x.id === c.sessionId);
  if (linked && !existing) c.slot = linked.slot;
  return sheet;
}

// Para otros bloques: recuentos de una sesión (por si los necesitan).
export async function countsOfSession(sessionId) {
  return byKey('counts', 'sessionId', sessionId);
}
