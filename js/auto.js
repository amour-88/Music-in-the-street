// Modo automático: la app propone la siguiente canción.
// proposeNext({sessionId, skip}) -> Promise<songId|null>   (contrato, lo usa play.js)
// chooseNext({...}) -> songId|null                          (lógica pura, se prueba con node)
//
// Reglas:
// - Sesión sin pases: la canción de apertura (isOpener).
// - Cierre (kv 'autoClosing' de la sesión, pedido a mano, o dentro de prefs.auto.closeWindowMin minutos antes del final
//   de la franja habitual en curso): las de cierre (isCloser) que falten, en su orden.
// - En medio: las de cierre solo si prefs.auto.closersInMiddle; la de apertura salvo si
//   prefs.auto.openerInMiddle === false; no repite hasta haber tocado las demás elegibles (o hasta que pase
//   prefs.auto.minRepeatMin si es > 0); nunca la misma que la anterior si hay alternativa; al azar,
//   con algo más de peso a las que más personas dan por pase si prefs.auto.weightByResults.
// - Lista propia activa (prefs.auto.activeOrderId): sigue esa lista, en ciclo, desde la última tocada.
// - Excluidas hoy (prefs.auto.excluded con date de hoy), las de nunca (prefs.auto.never) y saltadas
//   (skip) no se proponen.
// - Cuenta todo lo tocado en la sesión (también peticiones y elegidas, y el pase en marcha).
import { getSongs, getOpenSession, passesOfSession, getPrefs, getKV, getAll, get, put, setAutoPrefs, uid } from './db.js';
import { dayKey } from './model.js';
import { songResults } from './stats.js';

const MIN = 60000;
const AFTER_SLOT_MIN = 60; // tras el final de la franja se sigue en cierre durante este rato

// Canciones que el automático no propone: las excluidas hoy y las de "nunca".
export function autoExcluded(auto = {}, today = dayKey(Date.now())) {
  return new Set([
    ...(auto.excluded && auto.excluded.date === today ? auto.excluded.songIds || [] : []),
    ...(auto.never || []),
  ]);
}

// ¿Puede salir esta canción en medio (fuera de la apertura y del cierre)?
export function middleOk(song, auto = {}) {
  if (song.isCloser && !auto.closersInMiddle) return false;
  if (song.isOpener && auto.openerInMiddle === false) return false;
  return true;
}

function hm(str) { const [h, m] = String(str || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); }
const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);

// ¿Estamos en el cierre? Devuelve false, true (cierre pedido a mano) o {since} (cierre por hora).
// kv 'autoClosing': {sessionId, since} (cierre pedido a mano a esa hora) o, de versiones viejas, el id.
export function closingSessionId(v) { return v && typeof v === 'object' ? v.sessionId ?? null : v || null; }

export function closingState({ prefs = {}, now = Date.now(), sessionId = null, autoClosing = null } = {}) {
  if (sessionId && closingSessionId(autoClosing) === sessionId) {
    return autoClosing && typeof autoClosing === 'object' && autoClosing.since != null ? { since: autoClosing.since } : true;
  }
  const win = prefs.auto?.closeWindowMin ?? 10;
  if (!(win > 0)) return false;
  const d = new Date(now);
  const base = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  for (const s of prefs.usualSlots || []) {
    const from = base + hm(s.from) * MIN;
    const to = base + hm(s.to) * MIN;
    if (!(to > from)) continue;
    const since = Math.max(from, to - win * MIN);
    if (now >= since && now < to + AFTER_SLOT_MIN * MIN) return { since };
  }
  return false;
}

// ¿Está la sesión en cierre (pedido a mano o por la hora)? Booleano, para la interfaz.
export function isClosing({ sessionId = null, prefs = {}, autoClosing = null, now = Date.now() } = {}) {
  return !!closingState({ prefs, now, sessionId, autoClosing });
}

// Canciones de cierre ya tocadas en este cierre.
function closersDone(played, closerIds, closing) {
  const done = new Set();
  if (closing && typeof closing === 'object' && closing.since != null) {
    for (const p of played) if (p.startedAt >= closing.since && closerIds.has(p.songId)) done.add(p.songId);
  }
  // Tramo final de la sesión: de atrás adelante hasta la última propuesta automática que no es de cierre.
  for (let i = played.length - 1; i >= 0; i--) {
    const p = played[i];
    if (closerIds.has(p.songId)) done.add(p.songId);
    else if (p.origin === 'auto') break;
  }
  return done;
}

// Peso suave por resultados: personas por pase de la canción frente a la media, con prudencia si hay pocos pases.
function weightFn(songStats) {
  if (!songStats) return () => 1;
  const m = songStats instanceof Map ? songStats : new Map(Object.entries(songStats));
  let tp = 0; let tn = 0;
  for (const e of m.values()) { tp += e.people || 0; tn += e.passes || 0; }
  const avg = tn ? tp / tn : 0;
  if (!(avg > 0)) return () => 1;
  const K = 3; // pases "imaginarios" en la media
  return (id) => {
    const e = m.get(id) || { people: 0, passes: 0 };
    const adj = ((e.people || 0) + K * avg) / ((e.passes || 0) + K);
    const r = Math.min(2, Math.max(0.5, adj / avg));
    return Math.sqrt(r); // entre 0,71 y 1,41
  };
}

function pickWeighted(list, weight, rng) {
  if (list.length === 1) return list[0];
  const ws = list.map((s) => Math.max(0.0001, weight(s.id)));
  const total = ws.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < list.length; i++) { r -= ws[i]; if (r < 0) return list[i]; }
  return list[list.length - 1];
}

export function chooseNext({
  songs = [], sessionPasses = [], songStats = null, prefs = {}, now = Date.now(),
  skip = [], closing = false, rng = Math.random,
} = {}) {
  const auto = prefs.auto || {};
  const today = dayKey(now);
  const excluded = autoExcluded(auto, today);
  const eligible = songs.filter((s) => !s.archived && !excluded.has(s.id)).sort(byOrder);
  const eligibleIds = new Set(eligible.map((s) => s.id));
  const played = sessionPasses.filter((p) => p && p.songId).sort((a, b) => a.startedAt - b.startedAt);
  const lastId = played.length ? played[played.length - 1].songId : null;
  const order = auto.activeOrderId ? (auto.orders || []).find((o) => o.id === auto.activeOrderId) : null;
  const orderIds = order ? (order.songIds || []).filter((id) => eligibleIds.has(id)) : null;
  const weight = auto.weightByResults ? weightFn(songStats) : () => 1;
  const minRepeatMs = (Number(auto.minRepeatMin) || 0) * MIN;

  const attempt = (skipSet) => {
    const ok = (s) => !skipSet.has(s.id);

    // 1. Apertura
    if (!played.length) {
      const op = eligible.find((s) => s.isOpener && ok(s));
      if (op) return op.id;
    }

    // 2. Cierre: las de cierre que falten, en su orden (el de la lista activa si están en ella)
    if (closing) {
      let closers = eligible.filter((s) => s.isCloser);
      if (orderIds) {
        const pos = (id) => { const i = orderIds.indexOf(id); return i < 0 ? 1e6 : i; };
        closers = closers.map((s, i) => [s, i]).sort((a, b) => pos(a[0].id) - pos(b[0].id) || a[1] - b[1]).map((x) => x[0]);
      }
      const done = closersDone(played, new Set(closers.map((s) => s.id)), closing);
      const next = closers.find((s) => !done.has(s.id) && ok(s));
      if (next) return next.id;
    }

    // 3. En medio
    let cands = eligible.filter((s) => middleOk(s, auto) && ok(s));
    if (!cands.length) cands = eligible.filter((s) => !s.isCloser && ok(s));
    if (!cands.length) cands = eligible.filter(ok);
    if (!cands.length) return null;
    const candIds = new Set(cands.map((s) => s.id));

    // 3a. Lista propia: en ciclo desde la última de la lista que he tocado
    if (orderIds && orderIds.some((id) => candIds.has(id))) {
      const inList = orderIds.filter((id) => candIds.has(id));
      let start = 0;
      for (let i = played.length - 1; i >= 0; i--) {
        const k = orderIds.indexOf(played[i].songId);
        if (k >= 0) { start = k + 1; break; }
      }
      for (let j = 0; j < orderIds.length; j++) {
        const id = orderIds[(start + j) % orderIds.length];
        if (candIds.has(id) && (id !== lastId || inList.length === 1)) return id;
      }
    }

    // 3b. Al azar sin repetir hasta completar el ciclo
    const count = new Map(); const last = new Map();
    for (const p of played) { count.set(p.songId, (count.get(p.songId) || 0) + 1); last.set(p.songId, p.startedAt); }
    const c = (s) => count.get(s.id) || 0;
    const minC = Math.min(...cands.map(c));
    let pool = cands.filter((s) => c(s) === minC
      || (minRepeatMs > 0 && c(s) > 0 && now - (last.get(s.id) || 0) >= minRepeatMs));
    if (pool.length > 1) pool = pool.filter((s) => s.id !== lastId);
    if (pool.length === 1 && pool[0].id === lastId) {
      const others = cands.filter((s) => s.id !== lastId);
      if (others.length) {
        const m2 = Math.min(...others.map(c));
        pool = others.filter((s) => c(s) === m2);
      }
    }
    if (!pool.length) pool = cands.filter((s) => s.id !== lastId);
    if (!pool.length) pool = cands;
    return pickWeighted(pool, weight, rng).id;
  };

  const skips = (skip || []).filter(Boolean);
  let r = attempt(new Set(skips));
  if (r == null && skips.length > 1) r = attempt(new Set([skips[skips.length - 1]]));
  if (r == null && skips.length) r = attempt(new Set());
  return r;
}

export async function proposeNext({ sessionId = null, skip = [] } = {}) {
  const [songs, prefs, activePass, autoClosing] = await Promise.all([
    getSongs(), getPrefs(), getKV('activePass', null), getKV('autoClosing', null),
  ]);
  let sid = sessionId;
  if (!sid) sid = activePass?.sessionId || (await getOpenSession())?.id || null;
  let sessionPasses = sid ? await passesOfSession(sid) : [];
  if (activePass && activePass.songId && activePass.sessionId === sid
    && !sessionPasses.some((p) => p.startedAt === activePass.startedAt && p.songId === activePass.songId)) {
    sessionPasses = [...sessionPasses, activePass];
  }
  const now = Date.now();
  const closing = closingState({ prefs, now, sessionId: sid, autoClosing });
  const songStats = prefs.auto?.weightByResults ? songResults(await getAll('passes')) : null;
  return chooseNext({ songs, sessionPasses, songStats, prefs, now, skip, closing });
}

// ---------- Ajustes (solo en el navegador) ----------

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  Promise.all([import('./settings.js'), import('./ui.js')]).then(([S, U]) => {
    S.registerSettingsSection({ id: 'auto', title: 'Modo automático', order: 50, render: (el) => renderAutoSettings(el, U) });
  });
}

async function renderAutoSettings(el, U) {
  const { h, clear, stepper, toggle, openSheet, confirmDialog, toast } = U;

  const setSongFlag = async (id, patch) => {
    const cur = await get('songs', id);
    if (cur) await put('songs', { ...cur, ...patch });
  };

  const draw = async () => {
    clear(el);
    const prefs = await getPrefs();
    const a = prefs.auto;
    const songs = await getSongs();
    const today = dayKey(Date.now());
    const excluded = new Set(a.excluded?.date === today ? a.excluded.songIds || [] : []);

    // Apertura
    const opener = h('select', { class: 'input' },
      h('option', { value: '' }, 'Ninguna'),
      songs.map((s) => h('option', { value: s.id, selected: !!s.isOpener }, s.name)));
    opener.addEventListener('change', async () => {
      for (const s of songs) {
        const want = s.id === opener.value;
        if (!!s.isOpener !== want) { s.isOpener = want; await setSongFlag(s.id, { isOpener: want }); }
      }
      toast('Apertura guardada');
    });

    // Cierre
    const closers = h('div', { class: 'auto-list' },
      songs.map((s) => toggle(s.isCloser, (v) => setSongFlag(s.id, { isCloser: v }), s.name)));

    // Nunca en el automático
    const never = new Set(a.never || []);
    const neverList = h('div', { class: 'auto-list' },
      songs.map((s) => toggle(never.has(s.id), async (v) => {
        const p = await getPrefs();
        const cur = new Set(p.auto.never || []);
        if (v) cur.add(s.id); else cur.delete(s.id);
        await setAutoPrefs({ never: [...cur] });
      }, s.name)));

    // Excluidas hoy
    const excl = h('div', { class: 'auto-list' },
      songs.map((s) => toggle(excluded.has(s.id), async (v) => {
        const p = await getPrefs();
        const cur = new Set(p.auto.excluded?.date === dayKey(Date.now()) ? p.auto.excluded.songIds || [] : []);
        if (v) cur.add(s.id); else cur.delete(s.id);
        await setAutoPrefs({ excluded: { date: dayKey(Date.now()), songIds: [...cur] } });
      }, s.name)));

    // Listas propias
    const orders = a.orders || [];
    const songName = new Map(songs.map((s) => [s.id, s.name]));
    const orderList = h('div', { class: 'auto-orders' },
      orders.length ? null : h('p', { class: 'muted small' }, 'No tienes listas. Sin lista, el orden es variado.'),
      orders.map((o) => {
        const active = o.id === a.activeOrderId;
        return h('div', { class: 'auto-order' + (active ? ' on' : '') },
          h('div', { class: 'auto-order-head' },
            h('strong', {}, o.name || 'Sin nombre'),
            active ? h('span', { class: 'auto-badge' }, 'En uso') : null),
          h('div', { class: 'muted small' }, (o.songIds || []).map((id) => songName.get(id)).filter(Boolean).join(' · ') || 'Vacía'),
          h('div', { class: 'auto-order-actions' },
            h('button', {
              class: 'btn btn-sm' + (active ? '' : ' btn-primary'),
              onclick: async () => { await setAutoPrefs({ activeOrderId: active ? null : o.id }); draw(); },
            }, active ? 'Dejar de usar' : 'Usar'),
            h('button', { class: 'btn btn-sm', onclick: () => editOrder(o) }, 'Editar'),
            h('button', {
              class: 'btn btn-sm btn-ghost',
              onclick: async () => {
                if (!await confirmDialog(`¿Borrar la lista "${o.name}"?`, { okText: 'Borrar', danger: true })) return;
                const p = await getPrefs();
                await setAutoPrefs({
                  orders: (p.auto.orders || []).filter((x) => x.id !== o.id),
                  activeOrderId: p.auto.activeOrderId === o.id ? null : p.auto.activeOrderId,
                });
                draw();
              },
            }, 'Borrar')));
      }),
      h('button', { class: 'btn btn-block', onclick: () => editOrder(null) }, '+ Nueva lista'));

    const editOrder = (o) => {
      const draft = { id: o?.id || uid(), name: o?.name || '', songIds: [...(o?.songIds || [])] };
      const name = h('input', { class: 'input', type: 'text', value: draft.name, placeholder: 'Por ejemplo: Pelayo mañana' });
      const listEl = h('ol', { class: 'auto-edit-list' });
      const addEl = h('div', { class: 'auto-edit-add' });
      const redraw = () => {
        clear(listEl);
        if (!draft.songIds.length) listEl.append(h('li', { class: 'muted small' }, 'Añade canciones de abajo, en el orden en que quieres tocarlas.'));
        draft.songIds.forEach((id, i) => {
          const move = (d) => { const j = i + d; if (j < 0 || j >= draft.songIds.length) return; [draft.songIds[i], draft.songIds[j]] = [draft.songIds[j], draft.songIds[i]]; redraw(); };
          listEl.append(h('li', { class: 'auto-edit-item' },
            h('span', { class: 'grow' }, songName.get(id) || '¿?'),
            h('button', { class: 'icon-btn', 'aria-label': 'Subir', disabled: i === 0, onclick: () => move(-1) }, '↑'),
            h('button', { class: 'icon-btn', 'aria-label': 'Bajar', disabled: i === draft.songIds.length - 1, onclick: () => move(1) }, '↓'),
            h('button', { class: 'icon-btn', 'aria-label': 'Quitar', onclick: () => { draft.songIds.splice(i, 1); redraw(); } }, '✕')));
        });
        clear(addEl);
        for (const s of songs) {
          const n = draft.songIds.filter((x) => x === s.id).length;
          addEl.append(h('button', { class: 'btn btn-sm', onclick: () => { draft.songIds.push(s.id); redraw(); } }, '+ ' + s.name + (n ? ` (${n})` : '')));
        }
      };
      redraw();
      const sh = openSheet({
        title: o ? 'Editar lista' : 'Nueva lista',
        full: true,
        body: h('div', {},
          h('div', { class: 'field' }, h('label', {}, 'Nombre'), name),
          h('div', { class: 'field-label' }, 'Orden'),
          listEl,
          h('div', { class: 'field-label' }, 'Añadir'),
          addEl),
        actions: [
          h('button', { class: 'btn', onclick: () => sh.close() }, 'Cancelar'),
          h('button', {
            class: 'btn btn-primary',
            onclick: async () => {
              draft.name = name.value.trim() || 'Mi lista';
              const p = await getPrefs();
              const list = [...(p.auto.orders || [])];
              const i = list.findIndex((x) => x.id === draft.id);
              if (i >= 0) list[i] = draft; else list.push(draft);
              await setAutoPrefs({ orders: list });
              sh.close();
              toast('Lista guardada');
              draw();
            },
          }, 'Guardar'),
        ],
      });
    };

    const minRep = stepper(a.minRepeatMin || 0, (v) => setAutoPrefs({ minRepeatMin: v }), { label: 'minutos sin repetir' });
    const closeWin = stepper(a.closeWindowMin ?? 10, (v) => setAutoPrefs({ closeWindowMin: v }), { label: 'minutos de cierre' });

    el.append(
      h('p', { class: 'muted small' }, 'Con el modo automático encendido (en Tocar), la app te dice qué canción tocar después.'),
      h('div', { class: 'field' }, h('label', {}, 'Canción de apertura (la primera de cada sesión)'), opener),
      h('div', { class: 'auto-sub' }, toggle(a.openerInMiddle !== false, (v) => setAutoPrefs({ openerInMiddle: v }), 'La de apertura también sale en medio, al azar con las demás')),
      h('div', { class: 'field-label' }, 'Canciones de cierre (para el final, en el orden del repertorio)'),
      closers,
      h('div', { class: 'auto-sub' }, toggle(!!a.closersInMiddle, (v) => setAutoPrefs({ closersInMiddle: v }), 'Las de cierre también salen en medio, al azar con las demás')),
      h('div', { class: 'field-label' }, 'Nunca en el automático (a mano las puedes tocar igual)'),
      neverList,
      h('div', { class: 'field-label' }, 'Excluidas hoy (mañana vuelven solas)'),
      excl,
      h('div', { class: 'field auto-num' },
        h('label', {}, 'Minutos mínimos sin repetir una canción (0 = hasta tocar todas las demás)'), minRep),
      h('div', { class: 'field auto-num' },
        h('label', {}, 'Minutos antes del final de tu horario habitual para empezar el cierre (0 = solo a mano)'), closeWin),
      toggle(a.weightByResults, (v) => setAutoPrefs({ weightByResults: v }), 'Algo más de peso a las que más personas dan por pase'),
      toggle(a.autoStart, (v) => setAutoPrefs({ autoStart: v }), 'Empezar sola la siguiente al terminar un pase'),
      h('div', { class: 'field-label auto-orders-title' }, 'Mis listas (órdenes propios)'),
      orderList,
    );
  };
  await draw();
}
