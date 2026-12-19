// Reglas de dominio puras, compartidas por todos los bloques.

// Billetes y monedas en céntimos, en el orden de la pantalla de recuento.
export const BILLS = [5000, 2000, 1000, 500];
export const COINS = [200, 100, 50, 20, 10, 5, 2, 1];
export const DENOMS = [...BILLS, ...COINS];

export function denomLabel(cents) {
  if (cents >= 100) return (cents / 100) + ' €';
  return '0,' + String(cents).padStart(2, '0') + ' €';
}

// Número finito o 0 (para cantidades que pueden llegar como texto o vacías: copias hechas fuera, datos viejos).
export function num(v) {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim().replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

// Personas que me dieron en un pase.
export function people(pass) {
  return num(pass?.coins) + num(pass?.bills);
}

// Fin de un tramo editado a mano (pase o sesión) con fecha y horas del mismo día: si el fin queda
// antes del inicio pero al pasar al día siguiente dura poco (cruza la medianoche, p. ej. 23:50-00:20),
// es del día siguiente. Si no, se devuelve tal cual (quien llama avisa de que el fin es anterior).
export function overnightEnd(start, end, maxMs = 12 * 3600000) {
  if (start == null || end == null || end >= start) return end;
  const d = new Date(end);
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()).getTime();
  return next >= start && next - start <= maxMs ? next : end;
}

// Normaliza un registro que llega de una copia de seguridad: cantidades y horas como números
// (un texto "3" sumaría como "03"; una hora en texto no entraría en los índices por fecha).
const NUM_FIELDS = {
  songs: ['order'],
  passes: ['coins', 'bills', 'startedAt', 'endedAt', 'durationSec', 'marginSec', 'position'],
  sessions: ['startedAt', 'endedAt'],
  places: ['level', 'lat', 'lng', 'uses', 'lastUsedAt'],
  notes: ['at'],
  counts: ['manualHours', 'manualTotalCents', 'createdAt'],
};
const TIME_FIELDS = new Set(['startedAt', 'endedAt', 'lastUsedAt', 'at', 'createdAt']);
function toNumOrNull(v, isTime) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = Number(String(v).trim().replace(',', '.'));
  if (Number.isFinite(n)) return n;
  if (isTime) { const t = Date.parse(String(v)); return Number.isFinite(t) ? t : null; }
  return null;
}
export function normalizeRecord(store, r) {
  if (!r || typeof r !== 'object') return r;
  const out = { ...r };
  for (const k of NUM_FIELDS[store] || []) {
    if (!(k in out)) continue;
    let v = toNumOrNull(out[k], TIME_FIELDS.has(k));
    if (v != null && (k === 'coins' || k === 'bills' || k === 'manualTotalCents')) v = Math.max(0, Math.round(v));
    if (v == null && (k === 'coins' || k === 'bills')) v = 0;
    out[k] = v;
  }
  if (store === 'counts' && out.units && typeof out.units === 'object') {
    const u = {};
    for (const [d, n] of Object.entries(out.units)) { const v = Math.max(0, Math.round(num(n))); if (v) u[d] = v; }
    out.units = u;
  }
  if (store === 'songs' && Array.isArray(out.versions)) {
    out.versions = out.versions.map((v) => (v && typeof v === 'object' ? { ...v, durationSec: num(v.durationSec) } : v));
  }
  return out;
}

// Total en céntimos de un recuento de caja.
// Si tiene desglose (units) se usa; si no, manualTotalCents.
export function countTotals(count) {
  const units = count?.units || {};
  let bills = 0; let coins = 0; let any = false;
  for (const d of BILLS) { const n = Number(units[d] || 0); if (n) any = true; bills += n * d; }
  for (const d of COINS) { const n = Number(units[d] || 0); if (n) any = true; coins += n * d; }
  const manual = Math.round(Number(count?.manualTotalCents) || 0); // por si llega como texto (copias hechas fuera)
  if (!any && manual > 0) return { bills: 0, coins: 0, total: manual, manual: true };
  return { bills, coins, total: bills + coins, manual: false };
}

function hm(str) { const [h, m] = String(str).split(':').map(Number); return h * 60 + (m || 0); }

// 'mañana' | 'tarde' | 'noche' según la hora de inicio.
export function slotFor(ts, prefs) {
  const d = new Date(ts);
  const mins = d.getHours() * 60 + d.getMinutes();
  if (mins < hm(prefs?.morningEnd || '15:00')) return 'mañana';
  if (mins < hm(prefs?.afternoonEnd || '21:00')) return 'tarde';
  return 'noche';
}

export const SLOTS = ['mañana', 'tarde', 'noche'];

// Duración de una sesión en ms (abierta = hasta ahora).
export function sessionDurationMs(session, now = Date.now()) {
  if (!session) return 0;
  return Math.max(0, (session.endedAt || now) - session.startedAt);
}

// ---------- Horas y medias por hora (compartido por Caja, calendario y Datos) ----------
export const HOUR_MS = 3600000;
// Por debajo de esto no se calcula nada "por hora" (8 s de sesión darían miles de €/h).
export const MIN_RATE_MS = 15 * 60000;

// valor por hora, o null si hay menos de MIN_RATE_MS de tiempo.
export function rate(value, ms) {
  if (!(ms >= MIN_RATE_MS) || !Number.isFinite(value)) return null;
  return value / (ms / HOUR_MS);
}

// Horas apuntadas a mano de un recuento sin sesión (en ms). sessionIds: Set de sesiones que existen.
export function manualMsOf(count, sessionIds) {
  if (count?.sessionId && sessionIds && sessionIds.has(count.sessionId)) return 0;
  const hrs = Number(count?.manualHours) || 0;
  return hrs > 0 ? hrs * HOUR_MS : 0;
}

// Horas tocadas = duración de las sesiones + horas a mano de los recuentos sin sesión.
export function playedMs(sessions = [], counts = [], now = Date.now()) {
  const ids = new Set(sessions.map((s) => s.id));
  let ms = 0;
  for (const s of sessions) ms += sessionDurationMs(s, now);
  for (const c of counts) ms += manualMsOf(c, ids);
  return ms;
}

// Clave de día local 'YYYY-MM-DD'.
export function dayKey(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// Inicio y fin (ms) del día local de una clave 'YYYY-MM-DD'.
export function dayRange(key) {
  const [y, m, d] = key.split('-').map(Number);
  const start = new Date(y, m - 1, d).getTime();
  const end = new Date(y, m - 1, d + 1).getTime() - 1;
  return [start, end];
}

// Sitios: devuelve [ciudad, calle, punto] (objetos o null) para un placeId.
export function placeLevels(placeId, placesById) {
  const chain = [];
  let p = placesById instanceof Map ? placesById.get(placeId) : placesById?.[placeId];
  let guard = 0;
  while (p && guard++ < 5) {
    chain.unshift(p);
    p = placesById instanceof Map ? placesById.get(p.parentId) : placesById?.[p.parentId];
  }
  return [chain[0] || null, chain[1] || null, chain[2] || null];
}

export function placePath(placeId, placesById, sep = ' › ') {
  return placeLevels(placeId, placesById).filter(Boolean).map((p) => p.name).join(sep);
}

// Versión activa de una canción y su duración.
export function activeVersion(song) {
  if (!song) return null;
  return song.versions.find((v) => v.id === song.activeVersionId) || song.versions[0] || null;
}

// Numeración por día de una lista de pases (1, 2, 3… por día, por hora de inicio).
// Devuelve Map passId -> número.
export function dayNumbers(passes) {
  const sorted = [...passes].sort((a, b) => a.startedAt - b.startedAt);
  const byDay = new Map();
  const out = new Map();
  for (const p of sorted) {
    const k = dayKey(p.startedAt);
    const n = (byDay.get(k) || 0) + 1;
    byDay.set(k, n);
    out.set(p.id, n);
  }
  return out;
}

export const ORIGIN_LABEL = { auto: 'automático', manual: 'elegida', request: 'petición' };
