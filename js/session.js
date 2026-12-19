// Sesiones: abrir, cerrar, cierre automático y guardado del pase en marcha.
// Además, la lógica pura del bloque Tocar (sin DOM), probada en test/play.test.mjs.
import { closingSessionId } from './auto.js';
import { put, getKV, setKV, getOpenSession, passesOfSession, getPrefs, getAll, putMany } from './db.js';
import { slotFor, activeVersion, num } from './model.js';
import { emit } from './bus.js';

// =====================================================================
// Lógica pura
// =====================================================================

// Momento de cierre automático de una sesión abierta, o null si sigue viva.
// passes: pases guardados de la sesión. hasActive: hay un pase en marcha en esa sesión.
export function autoCloseAt(session, passes, { now = Date.now(), autoCloseMin = 45, hasActive = false } = {}) {
  if (!session || session.endedAt || hasActive) return null;
  const lastEnd = passes.reduce((m, p) => Math.max(m, p.endedAt || p.startedAt || 0), 0);
  const lastActivity = Math.max(session.startedAt, lastEnd);
  if (now - lastActivity <= autoCloseMin * 60000) return null;
  return lastActivity;
}

// Recalcula posición (1, 2, 3…) y canción anterior de los pases de una sesión.
// Devuelve solo los pases que cambian (copias).
export function renumber(passes) {
  const sorted = [...passes].sort((a, b) => a.startedAt - b.startedAt);
  const changed = [];
  sorted.forEach((p, i) => {
    const prev = sorted[i - 1] || null;
    const want = { position: i + 1, prevSongId: prev ? prev.songId : null, prevSongName: prev ? prev.songName : null };
    if (p.position !== want.position || p.prevSongId !== want.prevSongId || p.prevSongName !== want.prevSongName) {
      changed.push({ ...p, ...want });
    }
  });
  return changed;
}

// Otra sesión que se solapa con s (abierta = hasta ahora), o null.
export function overlapsOther(s, sessions, now = Date.now()) {
  const a0 = s.startedAt; const a1 = s.endedAt || now;
  return sessions.find((o) => o.id !== s.id && o.startedAt < a1 && (o.endedAt || now) > a0) || null;
}

// Construye el pase en marcha (kv 'activePass').
export function buildActivePass({ song, session, sessionPasses = [], marginSec = 20, origin = 'manual', placeId = null, now = Date.now() }) {
  const v = activeVersion(song) || { id: null, name: '', durationSec: 0 };
  const sorted = [...sessionPasses].sort((a, b) => a.startedAt - b.startedAt);
  const prev = sorted[sorted.length - 1] || null;
  return {
    sessionId: session ? session.id : null,
    songId: song.id, songName: song.name,
    versionId: v.id, versionName: v.name, durationSec: v.durationSec || 0,
    marginSec,
    startedAt: now,
    endsAt: now + ((v.durationSec || 0) + marginSec) * 1000,
    coins: 0, bills: 0,
    origin,
    position: sorted.length + 1,
    prevSongId: prev ? prev.songId : null,
    prevSongName: prev ? prev.songName : null,
    placeId,
    log: [],
  };
}

// Convierte el pase en marcha en un registro de 'passes'.
export function passFromActive(a, endedAt) {
  const end = Math.max(a.startedAt, Math.min(endedAt, a.endsAt || endedAt));
  return {
    sessionId: a.sessionId, songId: a.songId, songName: a.songName,
    versionId: a.versionId, versionName: a.versionName, durationSec: a.durationSec, marginSec: a.marginSec,
    startedAt: a.startedAt, endedAt: end,
    coins: num(a.coins), bills: num(a.bills),
    origin: a.origin || 'manual', position: a.position,
    prevSongId: a.prevSongId ?? null, prevSongName: a.prevSongName ?? null,
    placeId: a.placeId ?? null, note: '',
  };
}

// Toques de moneda y billete sobre el pase en marcha (muta y devuelve a).
export function tapActive(a, kind, now = Date.now()) {
  if (kind === 'bill') a.bills = num(a.bills) + 1; else a.coins = num(a.coins) + 1;
  (a.log ||= []).push({ t: now, kind: kind === 'bill' ? 'bill' : 'coin' });
  return a;
}
export function undoActive(a) {
  const last = (a.log || []).pop();
  const kind = last ? last.kind : (a.coins > 0 ? 'coin' : a.bills > 0 ? 'bill' : null);
  if (kind === 'bill' && a.bills > 0) a.bills--;
  else if (kind === 'coin' && a.coins > 0) a.coins--;
  return kind;
}

// Por canción: {count, last} de los pases de una lista.
export function songStats(passes) {
  const m = new Map();
  for (const p of passes) {
    const s = m.get(p.songId) || { count: 0, last: 0 };
    s.count++; s.last = Math.max(s.last, p.startedAt);
    m.set(p.songId, s);
  }
  return m;
}

// Ordena canciones. leastRecent: primero las no tocadas (en su orden), luego por la vez más antigua.
export function sortSongs(songs, stats, leastRecent) {
  const base = [...songs].sort((a, b) => a.order - b.order);
  if (!leastRecent) return base;
  return base.sort((a, b) => {
    const la = stats.get(a.id)?.last || 0; const lb = stats.get(b.id)?.last || 0;
    if (la === lb) return a.order - b.order;
    return la - lb;
  });
}

// Filtro "Lo que llevo más sin tocar" con el automático puesto: cambia la propuesta del automático
// (proposed) por la que más llevo sin tocar en la sesión. Respeta la apertura (sin pases no cambia),
// las excluidas (hoy y nunca), las saltadas y el cierre: en el cierre, si lo propuesto es una de final,
// se queda. En medio solo elige las que pueden salir en medio (auto.closersInMiddle, auto.openerInMiddle).
// Devuelve el id a proponer.
export function leastRecentProposal(proposed, {
  songs = [], sessionPasses = [], excluded = [], skip = [], hasActive = false, auto = {}, closing = false,
} = {}) {
  if (!proposed || (!sessionPasses.length && !hasActive)) return proposed;
  const prop = songs.find((s) => s.id === proposed);
  if (prop && prop.isCloser && (closing || !auto.closersInMiddle)) return proposed;
  const ex = new Set(excluded); const sk = new Set(skip);
  const inMiddle = (x) => !(x.isCloser && !auto.closersInMiddle) && !(x.isOpener && auto.openerInMiddle === false);
  const pick = sortSongs(songs, songStats(sessionPasses), true)
    .find((x) => !x.archived && inMiddle(x) && !ex.has(x.id) && !sk.has(x.id));
  return pick ? pick.id : proposed;
}

// Distancia en metros entre dos puntos GPS.
export function distanceM(lat1, lng1, lat2, lng2) {
  const R = 6371000; const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad; const dLng = (lng2 - lng1) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

// El sitio con GPS más cercano a menos de maxM metros, o null.
export function nearestPlace(places, lat, lng, maxM = 300) {
  let best = null; let bestD = Infinity;
  for (const p of places) {
    if (p.lat == null || p.lng == null) continue;
    const d = distanceM(lat, lng, p.lat, p.lng);
    if (d < bestD) { best = p; bestD = d; }
  }
  return best && bestD < maxM ? { place: best, distance: bestD } : null;
}

// =====================================================================
// Sesiones (IndexedDB)
// =====================================================================

// Guarda el pase en marcha como pase y borra 'activePass'. Devuelve el pase guardado o null.
// Idempotente: si ese pase ya está guardado (misma sesión, canción y hora de inicio) no lo duplica,
// y solo borra 'activePass' si sigue siendo este mismo pase.
const saving = new Map(); // startedAt -> Promise
export async function saveActivePass(active, endedAt = Date.now()) {
  if (!active) return null;
  const key = active.sessionId + '|' + active.startedAt;
  if (saving.has(key)) return saving.get(key);
  const job = (async () => {
    const prev = active.sessionId ? await passesOfSession(active.sessionId) : [];
    const dup = prev.find((p) => p.startedAt === active.startedAt && p.songId === active.songId);
    const rec = dup || await put('passes', passFromActive(active, endedAt));
    const cur = await getKV('activePass', null);
    if (cur && cur.startedAt === active.startedAt) await setKV('activePass', null);
    emit('active-pass', null);
    return rec;
  })();
  saving.set(key, job);
  try { return await job; } finally { setTimeout(() => saving.delete(key), 5000); }
}

// Si hay un pase en marcha guardado en kv, lo guarda (lo usa endSession).
export async function finalizeActivePass(endedAt = Date.now()) {
  const a = await getKV('activePass', null);
  if (!a) return null;
  return saveActivePass(a, endedAt);
}

// Cierra la sesión abierta si lleva más de prefs.autoCloseMin sin pases. Devuelve la sesión cerrada o null.
export async function checkAutoClose(now = Date.now()) {
  const open = await getOpenSession();
  if (!open) return null;
  const prefs = await getPrefs();
  const active = await getKV('activePass', null);
  const passes = await passesOfSession(open.id);
  const at = autoCloseAt(open, passes, { now, autoCloseMin: prefs.autoCloseMin, hasActive: !!(active && active.sessionId === open.id) });
  if (at == null) return null;
  return put('sessions', { ...open, endedAt: at });
}

// La sesión en marcha (tras comprobar el cierre automático), o null.
export async function getCurrentSession() {
  await checkAutoClose();
  return getOpenSession();
}

// Empieza sesión (si ya hay una abierta, la devuelve).
// Una sola a la vez: dos toques seguidos (o un toque y un primer pase) no abren dos sesiones.
let startingSession = null;
export function startSession(opts = {}) {
  if (!startingSession) startingSession = doStartSession(opts).finally(() => { startingSession = null; });
  return startingSession;
}
async function doStartSession({ autoOpened = false, now = Date.now() } = {}) {
  const cur = await getCurrentSession();
  if (cur) return cur;
  const prefs = await getPrefs();
  const placeId = await getKV('currentPlaceId', null);
  const s = await put('sessions', {
    startedAt: now, endedAt: null, slot: slotFor(now, prefs), placeId: placeId || null, autoOpened,
  });
  // Propone el sitio más cercano (solo en el navegador).
  if (typeof window !== 'undefined') {
    import('./places.js').then((m) => m.suggestNearbyPlace?.()).catch(() => {});
  }
  return s;
}

// Termina la sesión abierta (guardando antes el pase en marcha). Devuelve la sesión cerrada o null.
export async function endSession(now = Date.now()) {
  const open = await getOpenSession();
  if (!open) return null;
  const a = await getKV('activePass', null);
  if (a && a.sessionId === open.id) await saveActivePass(a, now);
  if (closingSessionId(await getKV('autoClosing', null)) === open.id) await setKV('autoClosing', null);
  return put('sessions', { ...open, endedAt: now });
}

// Sesión para un pase nuevo: cierra la vieja si toca y abre una sola si no hay.
export async function ensureSessionForPass() {
  return startSession({ autoOpened: true });
}

// Recalcula posiciones y canción anterior de una sesión (tras editar o borrar pases).
export async function renumberSession(sessionId) {
  if (!sessionId) return;
  const changed = renumber(await passesOfSession(sessionId));
  if (changed.length) await putMany('passes', changed);
}

// Cambia el placeId de todos los pases, notas y sesiones que apuntan a fromId.
export async function repointPlace(fromIds, toId) {
  const set = new Set(fromIds);
  for (const store of ['passes', 'notes', 'sessions']) {
    const list = (await getAll(store)).filter((r) => set.has(r.placeId));
    if (list.length) await putMany(store, list.map((r) => ({ ...r, placeId: toId })));
  }
  // El pase en marcha también (si no, se guardaría con un sitio borrado).
  const a = await getKV('activePass', null);
  if (a && set.has(a.placeId)) await setKV('activePass', { ...a, placeId: toId });
}
