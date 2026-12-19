// Exportar a Excel (cuatro hojas: Pases, Sesiones, Notas, Caja), copia de seguridad en JSON e importación.
// Las partes puras (buildExcelSheets, encode/decode de la copia, validateBackup) se prueban con node.
import { getAll, STORES, openDB, invalidatePrefs, getPrefs } from './db.js';
import { emit } from './bus.js';
import { people, num, normalizeRecord, countTotals, dayKey, dayRange, dayNumbers, placeLevels, placePath, DENOMS, denomLabel, ORIGIN_LABEL, sessionDurationMs, slotFor } from './model.js';
import { buildXlsx, XLSX_MIME } from './xlsx.js';
import { filterData } from './stats.js';

const ui = () => import('./ui.js'); // solo en el navegador

export async function loadAll() {
  const out = {};
  for (const s of STORES) out[s] = await getAll(s);
  return out;
}

// ---------- Excel ----------

const pad2 = (n) => String(n).padStart(2, '0');
function fmtDMY(ts) { const d = new Date(ts); return pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + '/' + d.getFullYear(); }
function fmtHM(ts) { const d = new Date(ts); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }

export function sessionLabel(s, prefs) {
  if (!s) return '';
  return `${fmtDMY(s.startedAt)} ${s.slot || slotFor(s.startedAt, prefs)} ${fmtHM(s.startedAt)}`;
}

const date = (ms) => (ms ? { v: ms, t: 'date' } : '');
const time = (ms) => (ms ? { v: ms, t: 'time' } : '');

// data: {songs, passes, sessions, places, notes, counts} (ya filtrado por fechas). Devuelve [{name, rows}].
export function buildExcelSheets(data, { prefs = {}, now = Date.now() } = {}) {
  const placesById = new Map((data.places || []).map((p) => [p.id, p]));
  const sessions = [...(data.sessions || [])].sort((a, b) => a.startedAt - b.startedAt);
  const sessById = new Map(sessions.map((s) => [s.id, s]));
  const allSessById = new Map((data.allSessions || data.sessions || []).map((s) => [s.id, s]));
  const passes = [...(data.passes || [])].sort((a, b) => a.startedAt - b.startedAt);
  const notes = [...(data.notes || [])].sort((a, b) => a.at - b.at);
  const counts = [...(data.counts || [])].sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || 0) - (b.createdAt || 0));
  const levels = (placeId) => placeLevels(placeId, placesById).map((p) => (p ? p.name : ''));
  const sLabel = (id) => sessionLabel(allSessById.get(id), prefs);

  // Pases
  const nums = dayNumbers(passes);
  const pasesRows = [['Número', 'Fecha', 'Hora inicio', 'Hora fin', 'Canción', 'Versión del acompañamiento', 'Duración',
    'Origen', 'Personas', 'Monedas', 'Billetes', 'Posición en la sesión', 'Canción anterior', 'Sesión',
    'Ciudad', 'Calle', 'Punto', 'Nota']];
  for (const p of passes) {
    const [c, s, pt] = levels(p.placeId);
    pasesRows.push([
      nums.get(p.id), date(p.startedAt), time(p.startedAt), time(p.endedAt), p.songName || '', p.versionName || '',
      p.durationSec != null ? { v: p.durationSec, t: 'mmss' } : '',
      ORIGIN_LABEL[p.origin] || p.origin || '', people(p), num(p.coins), num(p.bills),
      p.position ?? '', p.prevSongName || '', sLabel(p.sessionId), c, s, pt, p.note || '',
    ]);
  }

  // Sesiones
  const passesBySess = new Map();
  for (const p of passes) {
    if (!passesBySess.has(p.sessionId)) passesBySess.set(p.sessionId, []);
    passesBySess.get(p.sessionId).push(p);
  }
  const moneyBySess = new Map();
  for (const c of counts) if (c.sessionId) moneyBySess.set(c.sessionId, (moneyBySess.get(c.sessionId) || 0) + countTotals(c).total);
  const tagsBySess = new Map();
  for (const n of notes) {
    if (!n.sessionId) continue;
    if (!tagsBySess.has(n.sessionId)) tagsBySess.set(n.sessionId, new Set());
    for (const t of n.tags || []) tagsBySess.get(n.sessionId).add(t);
  }
  const sesRows = [['Fecha', 'Franja', 'Inicio', 'Fin', 'Duración', 'Ciudad', 'Calle', 'Punto', 'Pases', 'Personas', 'Total €', 'Etiquetas']];
  for (const s of sessions) {
    const ps = passesBySess.get(s.id) || [];
    const [c, st, pt] = levels(s.placeId);
    sesRows.push([
      date(s.startedAt), s.slot || slotFor(s.startedAt, prefs), time(s.startedAt), time(s.endedAt),
      { v: Math.round(sessionDurationMs(s, now) / 1000), t: 'dur' }, c, st, pt,
      ps.length, ps.reduce((a, p) => a + people(p), 0),
      moneyBySess.has(s.id) ? { v: moneyBySess.get(s.id), t: 'euro' } : '',
      [...(tagsBySess.get(s.id) || [])].join(', '),
    ]);
  }

  // Notas
  const notasRows = [['Fecha', 'Hora', 'Sesión', 'Sitio', 'Etiquetas', 'Texto']];
  for (const n of notes) {
    notasRows.push([date(n.at), time(n.at), sLabel(n.sessionId), n.placeId ? placePath(n.placeId, placesById) : '', (n.tags || []).join(', '), n.text || '']);
  }

  // Caja
  const cajaRows = [['Fecha', 'Sesión', ...DENOMS.map(denomLabel), 'Total billetes', 'Total monedas', 'Total']];
  for (const c of counts) {
    const t = countTotals(c);
    const sess = c.sessionId ? allSessById.get(c.sessionId) : null;
    let sl = sess ? sessionLabel(sess, prefs) : 'sin sesión';
    if (!sess) {
      const extra = [c.slot, c.manualHours ? String(c.manualHours).replace('.', ',') + ' h' : ''].filter(Boolean).join(', ');
      if (extra) sl += ` (${extra})`;
    }
    const dms = c.date ? dayRange(c.date)[0] : c.createdAt;
    cajaRows.push([
      date(dms), sl,
      ...DENOMS.map((d) => (t.manual ? '' : Number(c.units?.[d] || 0))),
      t.manual ? '' : { v: t.bills, t: 'euro' },
      t.manual ? '' : { v: t.coins, t: 'euro' },
      { v: t.total, t: 'euro' },
    ]);
  }

  return [
    { name: 'Pases', rows: pasesRows },
    { name: 'Sesiones', rows: sesRows },
    { name: 'Notas', rows: notasRows },
    { name: 'Caja', rows: cajaRows },
  ];
}

// range: {from, to} 'YYYY-MM-DD' o null (todo)
export function excelFileName(range = {}, now = Date.now()) {
  if (range.from || range.to) return `calle-${range.from || 'inicio'}_${range.to || dayKey(now)}.xlsx`;
  return `calle-${dayKey(now)}.xlsx`;
}

export async function exportExcel(range = {}) {
  const all = await loadAll();
  const prefs = await getPrefs();
  const f = filterData(all, range);
  f.allSessions = all.sessions;
  const bytes = buildXlsx(buildExcelSheets(f, { prefs }));
  const { downloadBlob, toast } = await ui();
  downloadBlob(new Blob([bytes], { type: XLSX_MIME }), excelFileName(range));
  toast(`Excel listo: ${f.passes.length} pases, ${f.sessions.length} sesiones`);
}

// ---------- Compartir (con la app de Claude, Drive, correo…) ----------
// Abre el menú de compartir del móvil con el archivo ya hecho. Si el navegador no sabe compartir
// archivos, lo descarga como siempre. Los datos solo salen del móvil si el usuario elige a quién.

export const CLAUDE_HINT = 'Son mis datos de músico callejero (app Calle): pases por canción con personas, monedas y billetes, sesiones con sitio y horario, notas y recuentos de caja. ';

// El navegador solo deja abrir el menú de compartir justo después de un toque. Si preparar el archivo
// tarda (muchos datos o fotos), ese toque caduca (NotAllowedError): entonces el archivo ya está hecho y
// se ofrece un botón "Compartir" en el aviso, que abre el menú con un toque nuevo.
async function shareOrDownload(blob, name, text) {
  const file = new File([blob], name, { type: blob.type });
  const data = { files: [file], title: name, text };
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share(data);
      return 'shared';
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancelled';
      if (e && e.name === 'NotAllowedError') {
        const { toast, downloadBlob } = await ui();
        toast('Archivo listo', {
          action: 'Compartir', ms: 15000,
          onAction: () => navigator.share(data).catch((err) => { if (err?.name !== 'AbortError') downloadBlob(blob, name); }),
        });
        return 'retry';
      }
    }
  }
  const { downloadBlob } = await ui();
  downloadBlob(blob, name);
  return 'downloaded';
}

export async function shareExcel(range = {}) {
  const all = await loadAll();
  const prefs = await getPrefs();
  const f = filterData(all, range);
  f.allSessions = all.sessions;
  const bytes = buildXlsx(buildExcelSheets(f, { prefs }));
  const res = await shareOrDownload(new Blob([bytes], { type: XLSX_MIME }), excelFileName(range), CLAUDE_HINT + 'Te pregunto:');
  const { toast } = await ui();
  if (res === 'downloaded') toast('Este navegador no deja compartir: Excel descargado');
}

export async function shareBackup() {
  const all = await loadAll();
  const obj = await buildBackup(all);
  const res = await shareOrDownload(new Blob([JSON.stringify(obj)], { type: 'application/json' }), backupFileName(), 'Copia de seguridad de Calle');
  const { toast } = await ui();
  if (res === 'downloaded') toast('Este navegador no deja compartir: copia descargada');
}

// ---------- Copia de seguridad ----------

export const BACKUP_APP = 'calle';
export const BACKUP_FORMAT = 1;

function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
const isBlob = (v) => typeof Blob !== 'undefined' && v instanceof Blob;

// Convierte Blobs (fotos) en {$blob: {type, base64}}, recorriendo el objeto.
export async function encodeValue(v) {
  if (isBlob(v)) return { $blob: { type: v.type || 'application/octet-stream', base64: bytesToB64(new Uint8Array(await v.arrayBuffer())) } };
  if (Array.isArray(v)) { const out = []; for (const x of v) out.push(await encodeValue(x)); return out; }
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = await encodeValue(x);
    return out;
  }
  return v;
}

export function decodeValue(v) {
  if (Array.isArray(v)) return v.map(decodeValue);
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === '$blob' && v.$blob && typeof v.$blob.base64 === 'string') {
      return new Blob([b64ToBytes(v.$blob.base64)], { type: v.$blob.type || '' });
    }
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = decodeValue(x);
    return out;
  }
  return v;
}

export async function buildBackup(all, now = Date.now()) {
  const stores = {};
  for (const s of STORES) stores[s] = await encodeValue(all[s] || []);
  return { app: BACKUP_APP, format: BACKUP_FORMAT, exportedAt: now, stores };
}

// Devuelve {ok, error?, counts?}
export function validateBackup(obj) {
  if (!obj || typeof obj !== 'object') return { ok: false, error: 'El archivo no es una copia de seguridad.' };
  if (obj.app !== BACKUP_APP) return { ok: false, error: 'Este archivo no es una copia de la app Calle.' };
  if (obj.format !== BACKUP_FORMAT) return { ok: false, error: 'Versión de copia desconocida (' + obj.format + ').' };
  if (!obj.stores || typeof obj.stores !== 'object') return { ok: false, error: 'La copia no tiene datos.' };
  const counts = {};
  for (const s of STORES) {
    const list = obj.stores[s] ?? [];
    if (!Array.isArray(list)) return { ok: false, error: `La parte "${s}" está dañada.` };
    for (const r of list) {
      const key = s === 'kv' ? r?.key : r?.id;
      if (!r || typeof r !== 'object' || key == null || key === '') return { ok: false, error: `Hay un registro dañado en "${s}".` };
    }
    counts[s] = list.length;
  }
  if (!Array.isArray(obj.stores.songs)) return { ok: false, error: 'La copia no tiene canciones.' };
  return { ok: true, counts };
}

export function backupFileName(now = Date.now()) { return `calle-copia-${dayKey(now)}.json`; }

export async function exportBackup() {
  const all = await loadAll();
  const obj = await buildBackup(all);
  const { downloadBlob, toast } = await ui();
  downloadBlob(new Blob([JSON.stringify(obj)], { type: 'application/json' }), backupFileName());
  toast('Copia de seguridad descargada');
}

// Reemplaza todos los datos por los de la copia, en una sola transacción.
export async function restoreBackup(obj) {
  const v = validateBackup(obj);
  if (!v.ok) throw new Error(v.error);
  const data = {};
  for (const s of STORES) data[s] = decodeValue(obj.stores[s] || []).map((r) => normalizeRecord(s, r));
  if (!data.kv.some((r) => r.key === 'seeded')) data.kv.push({ key: 'seeded', value: true });
  const d = await openDB();
  await new Promise((resolve, reject) => {
    const tx = d.transaction(STORES, 'readwrite');
    for (const s of STORES) {
      const st = tx.objectStore(s);
      st.clear();
      for (const r of data[s]) st.put(r);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Importación cancelada'));
  });
  invalidatePrefs();
  const prefs = await getPrefs();
  for (const s of STORES) emit('change', { store: s, id: null, op: 'bulk' });
  emit('prefs', prefs);
  return v.counts;
}

// Lee un archivo elegido por el usuario, valida, pide confirmación y restaura.
const pl = (n, sing, plu = sing + 's') => n + ' ' + (n === 1 ? sing : plu);

export async function importBackupFile(file) {
  const { confirmDialog, toast, applyTheme } = await ui();
  let obj;
  try { obj = JSON.parse(await file.text()); } catch (e) { toast('No se puede leer: no es un archivo JSON.'); return false; }
  const v = validateBackup(obj);
  if (!v.ok) { toast(v.error); return false; }
  const c = v.counts;
  const when = obj.exportedAt ? ' del ' + fmtDMY(obj.exportedAt) + ' a las ' + fmtHM(obj.exportedAt) : '';
  const ok = await confirmDialog(
    `Copia${when}: ${pl(c.passes, 'pase')}, ${pl(c.sessions, 'sesión', 'sesiones')}, ${pl(c.notes, 'nota')}, ${pl(c.counts, 'recuento')} de caja y ${pl(c.songs, 'canción', 'canciones')}. `
    + 'Se borrará todo lo que hay ahora en la app y se pondrá esto en su lugar. No se puede deshacer.',
    { title: 'Restaurar copia', okText: 'Reemplazar todo', danger: true });
  if (!ok) return false;
  try {
    await restoreBackup(obj);
  } catch (e) {
    toast('No se ha podido restaurar: ' + (e.message || e));
    return false;
  }
  applyTheme((await getPrefs()).theme);
  toast('Copia restaurada');
  return true;
}
