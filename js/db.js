// Acceso a IndexedDB. Ver ARQUITECTURA.md para el modelo de datos.
import { emit } from './bus.js';

const DB_NAME = 'calle';
const DB_VERSION = 1;

export const STORES = ['songs', 'passes', 'sessions', 'places', 'notes', 'counts', 'kv'];

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      const mk = (name, indexes = []) => {
        if (d.objectStoreNames.contains(name)) return;
        const s = d.createObjectStore(name, { keyPath: 'id' });
        for (const i of indexes) s.createIndex(i, i);
      };
      mk('songs');
      mk('passes', ['sessionId', 'startedAt', 'songId']);
      mk('sessions', ['startedAt']);
      mk('places', ['parentId']);
      mk('notes', ['at', 'sessionId']);
      mk('counts', ['date', 'sessionId']);
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv', { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const d = req.result;
      // Otra ventana con una versión nueva de la base: cerramos para no bloquearla.
      d.onversionchange = () => { d.close(); dbPromise = null; };
      resolve(d);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onblocked = () => {
      const msg = 'Cierra otras ventanas de Calle para poder abrir los datos.';
      emit('db-blocked', msg);
      if (typeof window !== 'undefined') import('./ui.js').then((u) => u.toast(msg, { ms: 8000 })).catch(() => {});
    };
  });
  return dbPromise;
}

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name, mode = 'readonly') {
  const d = await openDB();
  return d.transaction(name, mode).objectStore(name);
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

export async function get(name, id) {
  if (id == null) return undefined;
  return reqP((await store(name)).get(id));
}

export async function getAll(name) {
  return reqP((await store(name)).getAll());
}

// Todos los registros cuyo índice está entre lower y upper (incluidos). Sin límites = todos con índice.
export async function byIndex(name, index, lower, upper) {
  const s = await store(name);
  let range = null;
  if (lower !== undefined && upper !== undefined) range = IDBKeyRange.bound(lower, upper);
  else if (lower !== undefined) range = IDBKeyRange.lowerBound(lower);
  else if (upper !== undefined) range = IDBKeyRange.upperBound(upper);
  return reqP(s.index(index).getAll(range));
}

export async function byKey(name, index, value) {
  const s = await store(name);
  return reqP(s.index(index).getAll(IDBKeyRange.only(value)));
}

// Guarda (crea o reemplaza). Si no tiene id se le asigna uno. Devuelve el objeto guardado.
export async function put(name, obj) {
  if (name !== 'kv' && !obj.id) obj.id = uid();
  const d = await openDB();
  const tx = d.transaction(name, 'readwrite');
  tx.objectStore(name).put(obj);
  await txDone(tx);
  emit('change', { store: name, id: obj.id ?? obj.key, op: 'put' });
  return obj;
}

export async function putMany(name, arr) {
  const d = await openDB();
  const tx = d.transaction(name, 'readwrite');
  const s = tx.objectStore(name);
  for (const obj of arr) {
    if (name !== 'kv' && !obj.id) obj.id = uid();
    s.put(obj);
  }
  await txDone(tx);
  emit('change', { store: name, id: null, op: 'bulk' });
  return arr;
}

export async function del(name, id) {
  const d = await openDB();
  const tx = d.transaction(name, 'readwrite');
  tx.objectStore(name).delete(id);
  await txDone(tx);
  emit('change', { store: name, id, op: 'delete' });
}

export async function clearStore(name) {
  const d = await openDB();
  const tx = d.transaction(name, 'readwrite');
  tx.objectStore(name).clear();
  await txDone(tx);
  emit('change', { store: name, id: null, op: 'clear' });
}

export async function clearAll() {
  for (const s of STORES) await clearStore(s);
}

// ---------- kv (ajustes y estado) ----------

export async function getKV(key, def = undefined) {
  const row = await reqP((await store('kv')).get(key));
  return row ? row.value : def;
}

export async function setKV(key, value) {
  const d = await openDB();
  const tx = d.transaction('kv', 'readwrite');
  if (value === undefined || value === null) tx.objectStore('kv').delete(key);
  else tx.objectStore('kv').put({ key, value });
  await txDone(tx);
  emit('change', { store: 'kv', id: key, op: 'put' });
}

// ---------- Ajustes ----------

export const DEFAULT_PREFS = {
  theme: 'dark',              // 'dark' | 'light' (modo sol)
  // Afinador
  aRef: 442,
  transpose: 'bb',            // 'bb' (nota escrita trompeta Si♭) | 'concert'
  tunerOpen: true,            // plegado/desplegado
  // Pases y sesiones
  marginSec: 20,
  autoCloseMin: 45,
  morningEnd: '15:00',        // antes de esto: mañana
  afternoonEnd: '21:00',      // antes de esto: tarde; después: noche
  usualSlots: [
    { name: 'Mañana', from: '12:00', to: '14:00' },
    { name: 'Tarde', from: '18:00', to: '19:30' },
  ],
  tags: ['lluvia', 'frío', 'calor', 'viento', 'poca gente', 'mucha gente', 'evento o fiesta',
    'sitio ocupado', 'me cambié de sitio', 'me fui antes', 'problema de sonido'],
  sortLeastRecent: false,     // ordenar la lista poniendo arriba lo que llevo más sin tocar
  calHeatScope: 'month',      // intensidad del calendario por 'month' o 'year'
  calHiddenDays: [],          // días de la semana ocultos en el calendario: 0 = lunes … 6 = domingo
  weatherCities: [],          // ciudades para la previsión de lluvia: [{name, lat, lon, region, country}]
  weatherCityId: null,        // ciudad activa: weather.cityId(c) = 'lat,lon' con 3 decimales
  // Modo automático
  auto: {
    enabled: false,
    minRepeatMin: 0,          // tiempo mínimo sin repetir (0 = solo la regla de ciclo)
    weightByResults: false,   // dar algo más de peso a las que más dan por pase
    autoStart: false,         // empezar sola la siguiente al terminar
    excluded: { date: null, songIds: [] }, // excluidas hoy (se ignora si date != hoy)
    never: [],                // songIds que el automático no propone nunca (a mano se pueden tocar)
    openerInMiddle: true,     // la de apertura también entra en el azar de en medio
    closersInMiddle: false,   // las de cierre también entran en el azar de en medio
    orders: [],               // [{id, name, songIds:[]}]
    activeOrderId: null,
  },
};

let prefsCache = null;

function mergeDeep(def, val) {
  if (Array.isArray(def)) return Array.isArray(val) ? val : def;
  if (def && typeof def === 'object') {
    const out = { ...def };
    if (val && typeof val === 'object') {
      for (const k of Object.keys(val)) out[k] = k in def ? mergeDeep(def[k], val[k]) : val[k];
    }
    return out;
  }
  return val === undefined ? def : val;
}

export async function getPrefs() {
  if (prefsCache) return prefsCache;
  const stored = await getKV('prefs', {});
  prefsCache = mergeDeep(DEFAULT_PREFS, stored);
  return prefsCache;
}

// Cambia ajustes de primer nivel. Para 'auto' pasa el objeto auto completo o usa setAutoPrefs.
export async function setPrefs(patch) {
  const cur = await getPrefs();
  prefsCache = { ...cur, ...patch };
  await setKV('prefs', prefsCache);
  emit('prefs', prefsCache);
  return prefsCache;
}

export async function setAutoPrefs(patch) {
  const cur = await getPrefs();
  return setPrefs({ auto: { ...cur.auto, ...patch } });
}

export function invalidatePrefs() { prefsCache = null; }

// ---------- Datos iniciales ----------

const SEED = [
  ['Hotel California', '2:59'],
  ['Concierto de Aranjuez', '3:18', { isOpener: true }],
  ['Caruso', '4:33'],
  ['Bohemian Rhapsody', '2:28'],
  ['Fly Me to the Moon', '2:29'],
  ['My Way', '3:24'],
  ["Can't Help Falling in Love", '3:32'],
  ['Somewhere Over the Rainbow', '3:23', { isCloser: true }],
  ['What a Wonderful World', '2:17', { isCloser: true }],
];

export async function ensureSeed() {
  if (await getKV('seeded')) return;
  const songs = SEED.map(([name, dur, flags], i) => {
    const [m, s] = dur.split(':').map(Number);
    const vId = uid();
    return {
      id: uid(), name, order: i,
      versions: [{ id: vId, name: 'original', durationSec: m * 60 + s }],
      activeVersionId: vId,
      isOpener: false, isCloser: false, archived: false,
      ...flags,
    };
  });
  await putMany('songs', songs);
  await setKV('seeded', true);
}

// ---------- Consultas comunes ----------

export async function getSongs({ includeArchived = false } = {}) {
  const all = await getAll('songs');
  return all.filter((s) => includeArchived || !s.archived).sort((a, b) => a.order - b.order);
}

// La sesión abierta (sin endedAt) más reciente, o null.
export async function getOpenSession() {
  const all = await getAll('sessions');
  const open = all.filter((s) => !s.endedAt).sort((a, b) => b.startedAt - a.startedAt);
  return open[0] || null;
}

export async function passesOfSession(sessionId) {
  const list = await byKey('passes', 'sessionId', sessionId);
  return list.sort((a, b) => a.startedAt - b.startedAt);
}

export async function passesBetween(fromMs, toMs) {
  const list = await byIndex('passes', 'startedAt', fromMs, toMs);
  return list.sort((a, b) => a.startedAt - b.startedAt);
}

export async function sessionsBetween(fromMs, toMs) {
  const list = await byIndex('sessions', 'startedAt', fromMs, toMs);
  return list.sort((a, b) => a.startedAt - b.startedAt);
}

export async function notesBetween(fromMs, toMs) {
  const list = await byIndex('notes', 'at', fromMs, toMs);
  return list.sort((a, b) => a.at - b.at);
}

// Pide al navegador que no borre los datos.
export async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch (e) { /* sin soporte */ }
  return false;
}
