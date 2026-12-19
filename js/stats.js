// Estadísticas: cálculos puros (sin DOM, se prueban con node). La presentación está en datos.js.
// Medida clave: personas por pase (ppp).
// Dinero en céntimos; €/h en céntimos por hora. Horas = duración de las sesiones.
// €/h solo cuenta sesiones con recuento de caja enlazado (y días sin sesión con horas apuntadas),
// para no diluirlo con sesiones sin contar.
import { people, num, countTotals, slotFor, sessionDurationMs, dayKey, dayRange, placeLevels, placePath, SLOTS, ORIGIN_LABEL, rate, manualMsOf } from './model.js';

export const HOUR = 3600000;
export const WEEKDAYS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const MONTHS_LONG = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export const FEW = 3; // menos de esto: pocas muestras

// a / b, o null si no se puede (división por cero, datos que faltan)
export function ratio(a, b) {
  return b > 0 && Number.isFinite(a) && Number.isFinite(b) ? a / b : null;
}

export function weekdayIdx(ts) { return (new Date(ts).getDay() + 6) % 7; } // lunes = 0

export function weekKey(ts) { // lunes de esa semana, 'YYYY-MM-DD'
  const d = new Date(ts);
  return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - weekdayIdx(ts)).getTime());
}
export function monthKey(ts) { return dayKey(ts).slice(0, 7); }

export function weekLabel(key) {
  const [y, m, d] = key.split('-').map(Number);
  const end = new Date(y, m - 1, d + 6);
  return `${d}/${m} – ${end.getDate()}/${end.getMonth() + 1}/${end.getFullYear()}`;
}
export function monthLabel(key) {
  const [y, m] = key.split('-').map(Number);
  return MONTHS_LONG[m - 1] + ' ' + y;
}

// ---------- Periodo ----------

// kind: 'mes' | 'mes-pasado' | '30' | 'año' | 'todo' | 'custom'. Devuelve {from, to} como 'YYYY-MM-DD' o null.
export function periodRange(kind, now = Date.now(), custom = {}) {
  const d = new Date(now);
  const y = d.getFullYear(); const m = d.getMonth();
  const k = (yy, mm, dd) => dayKey(new Date(yy, mm, dd).getTime());
  switch (kind) {
    case 'mes': return { from: k(y, m, 1), to: k(y, m + 1, 0) };
    case 'mes-pasado': return { from: k(y, m - 1, 1), to: k(y, m, 0) };
    case '30': return { from: k(y, m, d.getDate() - 29), to: k(y, m, d.getDate()) };
    case 'año': return { from: k(y, 0, 1), to: k(y, 11, 31) };
    case 'custom': {
      let from = custom.from || null; let to = custom.to || null;
      if (from && to && from > to) [from, to] = [to, from];
      return { from, to };
    }
    default: return { from: null, to: null };
  }
}

// Filtra los datos por días (incluidos). Canciones y sitios no se filtran.
// Recuentos: si están enlazados a una sesión, van con ella; si no, por su fecha.
export function filterData(data, { from = null, to = null } = {}) {
  const inK = (key) => (!from || key >= from) && (!to || key <= to);
  const sessions = (data.sessions || []).filter((s) => inK(dayKey(s.startedAt)));
  const allSess = new Set((data.sessions || []).map((s) => s.id));
  const sessIds = new Set(sessions.map((s) => s.id));
  return {
    ...data,
    sessions,
    passes: (data.passes || []).filter((p) => inK(dayKey(p.startedAt))),
    notes: (data.notes || []).filter((n) => inK(dayKey(n.at))),
    counts: (data.counts || []).filter((c) => (c.sessionId && allSess.has(c.sessionId)
      ? sessIds.has(c.sessionId)
      : !!c.date && inK(c.date))),
  };
}

// ---------- Acumuladores ----------

function acc() {
  return { passes: 0, people: 0, coins: 0, bills: 0, sessPeople: 0, sessions: 0, ms: 0, manualMs: 0, euros: 0, money: 0, moneyMs: 0 };
}
function addPass(a, p, inSession) {
  const n = people(p);
  a.passes++; a.people += n; a.coins += num(p.coins); a.bills += num(p.bills);
  if (inSession) a.sessPeople += n;
}
// w: fracción de la sesión que va a este grupo (sitios, horas)
function addSession(a, si, w = 1) {
  a.sessions += w;
  a.ms += si.ms * w;
  if (si.money != null) {
    a.euros += si.money * w;
    if (si.ms > 0) { a.money += si.money * w; a.moneyMs += si.ms * w; }
  }
}
function addManual(a, m) {
  a.euros += m.total;
  a.manualMs += m.ms;
  if (m.ms > 0) { a.money += m.total; a.moneyMs += m.ms; }
}

// ppp personas/pase · bpp billetes/pase · billShare billetes/personas · pph personas/hora · eph céntimos/hora
// hours = sesiones + horas a mano de recuentos sin sesión (igual que el calendario, model.playedMs).
// pph y eph: null con menos de 15 min (model.rate).
export function metrics(a) {
  return {
    ...a,
    hours: (a.ms + (a.manualMs || 0)) / HOUR,
    ppp: ratio(a.people, a.passes),
    bpp: ratio(a.bills, a.passes),
    billShare: ratio(a.bills, a.people),
    pph: rate(a.sessPeople, a.ms),
    eph: rate(a.money, a.moneyMs),
  };
}

// ---------- Preparación ----------

function prepare(data) {
  const now = data.now ?? Date.now();
  const prefs = data.prefs || {};
  const sessions = [...(data.sessions || [])].sort((a, b) => a.startedAt - b.startedAt);
  const passes = [...(data.passes || [])].sort((a, b) => a.startedAt - b.startedAt);
  const placesById = new Map((data.places || []).map((p) => [p.id, p]));
  const songsById = new Map((data.songs || []).map((s) => [s.id, s]));
  const sessById = new Map(sessions.map((s) => [s.id, s]));

  const passesBySess = new Map();
  for (const p of passes) {
    if (!sessById.has(p.sessionId)) continue;
    if (!passesBySess.has(p.sessionId)) passesBySess.set(p.sessionId, []);
    passesBySess.get(p.sessionId).push(p);
  }
  const moneyBySess = new Map();
  const manual = [];
  for (const c of data.counts || []) {
    const total = countTotals(c).total || 0;
    if (c.sessionId && sessById.has(c.sessionId)) moneyBySess.set(c.sessionId, (moneyBySess.get(c.sessionId) || 0) + total);
    else {
      const ts = c.date ? dayRange(c.date)[0] + 12 * HOUR : (c.createdAt || now);
      manual.push({ c, total, ms: manualMsOf(c, sessById), ts, slot: c.slot || null });
    }
  }
  const infos = sessions.map((s) => {
    const ps = passesBySess.get(s.id) || [];
    let ppl = 0; let bills = 0;
    for (const p of ps) { ppl += people(p); bills += num(p.bills); }
    return { s, ms: sessionDurationMs(s, now), passes: ps, people: ppl, bills, money: moneyBySess.has(s.id) ? moneyBySess.get(s.id) : null };
  });
  const slotOfPass = (p) => sessById.get(p.sessionId)?.slot || slotFor(p.startedAt, prefs);
  return { now, prefs, sessions, passes, placesById, songsById, sessById, infos, manual, slotOfPass };
}

// Agrupación genérica.
//   passKey(p) -> clave | null
//   sessKeys(info) -> [[clave, fracción], …]
//   manualKey(m) -> clave | null   (recuentos sin sesión)
function group(P, { passKey, sessKeys, manualKey, label, order }) {
  const m = new Map();
  const get = (k) => { if (!m.has(k)) m.set(k, acc()); return m.get(k); };
  for (const p of P.passes) {
    const k = passKey(p);
    if (k != null) addPass(get(k), p, P.sessById.has(p.sessionId));
  }
  if (sessKeys) {
    for (const si of P.infos) {
      for (const [k, w] of sessKeys(si)) if (k != null && w > 0) addSession(get(k), si, w);
    }
  }
  if (manualKey) {
    for (const mm of P.manual) { const k = manualKey(mm); if (k != null) addManual(get(k), mm); }
  }
  const rows = [...m].map(([key, a]) => ({ key, label: label ? label(key) : String(key), ...metrics(a) }));
  rows.sort(order || ((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0)));
  return rows;
}

// Reparte la duración de una sesión por horas de reloj: [[hora, fracción], …]
export function hourSplit(start, end) {
  const total = end - start;
  if (!(total > 0)) return [];
  const out = new Map();
  let t = start;
  let guard = 0;
  while (t < end && guard++ < 24 * 60) {
    const d = new Date(t);
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime();
    const seg = Math.min(next, end) - t;
    out.set(d.getHours(), (out.get(d.getHours()) || 0) + seg / total);
    t = next;
  }
  return [...out];
}

function levelKey(P, placeId, level) {
  if (!placeId) return '';
  const node = placeLevels(placeId, P.placesById)[level - 1];
  return node ? node.id : '';
}

// Reparte una sesión por sitios según los pases hechos en cada uno.
function placeSplit(P, si, level) {
  if (!si.passes.length) return [[levelKey(P, si.s.placeId, level), 1]];
  const m = new Map();
  for (const p of si.passes) {
    const k = levelKey(P, p.placeId ?? si.s.placeId, level);
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m].map(([k, n]) => [k, n / si.passes.length]);
}

const LEVEL_NONE = { 1: 'Sin ciudad', 2: 'Sin calle o zona', 3: 'Sin punto exacto' };

// ---------- Cálculo principal ----------

export function computeStats(data) {
  const P = prepare(data);

  // Totales
  const T = acc();
  for (const p of P.passes) addPass(T, p, P.sessById.has(p.sessionId));
  for (const si of P.infos) addSession(T, si);
  for (const mm of P.manual) addManual(T, mm);
  const totals = { ...metrics(T), manualCounts: P.manual.length, songCount: 0 };

  // Por canción (y por versión, sin mezclar medias)
  const songMap = new Map();
  for (const p of P.passes) {
    const id = p.songId || 'nombre:' + p.songName;
    if (!songMap.has(id)) songMap.set(id, { a: acc(), versions: new Map(), lastName: p.songName });
    const e = songMap.get(id);
    addPass(e.a, p, P.sessById.has(p.sessionId));
    e.lastName = p.songName || e.lastName;
    const vk = (p.versionId || p.versionName || '?') + '|' + (p.durationSec ?? '');
    if (!e.versions.has(vk)) e.versions.set(vk, { a: acc(), versionName: p.versionName || 'sin nombre', durationSec: p.durationSec ?? null });
    addPass(e.versions.get(vk).a, p, false);
  }
  const songs = [...songMap].map(([id, e]) => ({
    key: id,
    label: P.songsById.get(id)?.name || e.lastName || '¿?',
    archived: !!P.songsById.get(id)?.archived,
    ...metrics(e.a),
    versions: [...e.versions].map(([vk, v]) => ({
      key: vk, label: v.versionName, durationSec: v.durationSec, ...metrics(v.a),
    })).sort((a, b) => b.passes - a.passes),
  })).sort((a, b) => (b.ppp ?? -1) - (a.ppp ?? -1));
  totals.songCount = songs.length;

  // Cuándo
  const weekday = group(P, {
    passKey: (p) => weekdayIdx(p.startedAt),
    sessKeys: (si) => [[weekdayIdx(si.s.startedAt), 1]],
    manualKey: (m) => weekdayIdx(m.ts),
    label: (k) => WEEKDAYS[k],
    order: (a, b) => a.key - b.key,
  });
  const slot = group(P, {
    passKey: (p) => P.slotOfPass(p),
    sessKeys: (si) => [[si.s.slot || slotFor(si.s.startedAt, P.prefs), 1]],
    manualKey: (m) => m.slot,
    order: (a, b) => SLOTS.indexOf(a.key) - SLOTS.indexOf(b.key),
  });
  const hour = group(P, {
    passKey: (p) => new Date(p.startedAt).getHours(),
    sessKeys: (si) => hourSplit(si.s.startedAt, si.s.startedAt + si.ms),
    label: (k) => String(k).padStart(2, '0') + ':00',
    order: (a, b) => a.key - b.key,
  });

  // Sitios en los tres niveles
  const places = {};
  for (const level of [1, 2, 3]) {
    places[level] = group(P, {
      passKey: (p) => levelKey(P, p.placeId ?? P.sessById.get(p.sessionId)?.placeId, level),
      sessKeys: (si) => placeSplit(P, si, level),
      label: (k) => (k ? (level === 1 ? P.placesById.get(k)?.name : placePath(k, P.placesById)) || '¿?' : LEVEL_NONE[level]),
    });
  }

  // Sesiones
  const sessions = P.infos.map((si) => ({
    key: si.s.id,
    id: si.s.id,
    startedAt: si.s.startedAt,
    endedAt: si.s.endedAt || null,
    slot: si.s.slot || slotFor(si.s.startedAt, P.prefs),
    place: si.s.placeId ? placePath(si.s.placeId, P.placesById) : '',
    ms: si.ms,
    hours: si.ms / HOUR,
    passes: si.passes.length,
    people: si.people,
    bills: si.bills,
    euros: si.money,
    ppp: ratio(si.people, si.passes.length),
    pph: rate(si.people, si.ms),
    eph: si.money != null ? rate(si.money, si.ms) : null,
  })).sort((a, b) => b.startedAt - a.startedAt);

  // Etiquetas de nota: sesiones con la etiqueta frente a las demás
  const tagsBySess = new Map();
  const sessionAt = (ts) => P.infos.find((si) => si.s.startedAt - 15 * 60000 <= ts && ts <= si.s.startedAt + si.ms + 30 * 60000)?.s.id;
  for (const n of data.notes || []) {
    const sid = n.sessionId && P.sessById.has(n.sessionId) ? n.sessionId : sessionAt(n.at);
    if (!sid) continue;
    if (!tagsBySess.has(sid)) tagsBySess.set(sid, new Set());
    for (const t of n.tags || []) tagsBySess.get(sid).add(t);
  }
  const allTags = new Set();
  for (const set of tagsBySess.values()) for (const t of set) allTags.add(t);
  const tags = [...allTags].map((tag) => {
    const w = acc(); const wo = acc();
    for (const si of P.infos) {
      const target = tagsBySess.get(si.s.id)?.has(tag) ? w : wo;
      addSession(target, si);
      for (const p of si.passes) addPass(target, p, true);
    }
    return { key: tag, label: tag, with: metrics(w), without: metrics(wo), sessions: w.sessions, ppp: ratio(w.people, w.passes) };
  }).sort((a, b) => b.sessions - a.sessions || a.label.localeCompare(b.label, 'es'));

  // Posición en la sesión y origen
  const position = group(P, {
    passKey: (p) => (p.position > 0 ? Math.min(p.position, 10) : null),
    label: (k) => (k === 10 ? '10.ª o más' : k + '.ª'),
    order: (a, b) => a.key - b.key,
  });
  const origin = group(P, {
    passKey: (p) => p.origin || 'manual',
    label: (k) => ORIGIN_LABEL[k] || k,
    order: (a, b) => ['auto', 'manual', 'request'].indexOf(a.key) - ['auto', 'manual', 'request'].indexOf(b.key),
  });

  // Semanas y meses
  const week = group(P, {
    passKey: (p) => weekKey(p.startedAt),
    sessKeys: (si) => [[weekKey(si.s.startedAt), 1]],
    manualKey: (m) => weekKey(m.ts),
    label: weekLabel,
    order: (a, b) => (a.key < b.key ? 1 : -1),
  });
  const month = group(P, {
    passKey: (p) => monthKey(p.startedAt),
    sessKeys: (si) => [[monthKey(si.s.startedAt), 1]],
    manualKey: (m) => monthKey(m.ts),
    label: monthLabel,
    order: (a, b) => (a.key < b.key ? 1 : -1),
  });

  return { totals, songs, weekday, slot, hour, places, sessions, tags, position, origin, week, month };
}

// Personas por pase de cada canción (todo el histórico), para el modo automático.
export function songResults(passes) {
  const m = new Map();
  for (const p of passes || []) {
    if (!p.songId) continue;
    const e = m.get(p.songId) || { passes: 0, people: 0 };
    e.passes++; e.people += people(p);
    m.set(p.songId, e);
  }
  return m;
}
