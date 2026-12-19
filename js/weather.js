// Previsión de lluvia para el calendario (Open-Meteo, sin clave ni cuenta).
// A internet solo sale el nombre de la ciudad que busco o sus coordenadas: nunca pases, dinero ni sitios.
// No importa ui.js: la lógica pura se prueba en node (test/weather.test.mjs).
import { getKV, setKV, getPrefs } from './db.js';

const HOUR = 3600000;
export const REFRESH_MS = 3 * HOUR;       // como mucho, una descarga cada 3 horas
export const RETRY_MS = 10 * 60000;       // si falla, no reintentar antes de 10 min
export const MAX_AGE_MS = 48 * HOUR;      // una previsión más vieja no se enseña
export const FETCH_TIMEOUT_MS = 8000;
export const KV_KEY = 'weather';

// Atajos para añadir sin buscar (funcionan sin conexión).
export const QUICK_CITIES = [
  { name: 'Oviedo', lat: 43.3603, lon: -5.8448, region: 'Asturias', country: 'España' },
  { name: 'Santiago de Compostela', lat: 42.8805, lon: -8.5457, region: 'Galicia', country: 'España' },
];

// ======================================================================
// Lógica pura
// ======================================================================

// Códigos WMO de lluvia fuerte: 63 y 65 lluvia moderada y fuerte, 81 y 82 chubascos fuertes, 95-99 tormenta.
const HEAVY_CODES = new Set([63, 65, 81, 82, 95, 96, 97, 98, 99]);
export const RAIN_ICON = { heavy: '🌧️', light: '🌦️' };
export const RAIN_LABEL = { heavy: 'lluvia fuerte', light: 'algo de lluvia' };

// {precip (mm), prob (%), code (WMO)} -> 'heavy' | 'light' | null
export function rainLevel(day) {
  if (!day) return null;
  const precip = Number(day.precip) || 0;
  const prob = Number(day.prob) || 0;
  const code = day.code == null ? null : Number(day.code);
  if (precip >= 5 || (code != null && HEAVY_CODES.has(code))) return 'heavy';
  if (precip >= 1 || prob >= 60) return 'light';
  return null;
}

// Tiempo del día para enseñarlo siempre (no solo la lluvia): icono y texto.
// Primero manda la lluvia (por mm, probabilidad o código); si no, el cielo según el código WMO.
export function skyOf(day) {
  if (!day) return null;
  const code = day.code == null ? null : Number(day.code);
  const rain = rainLevel(day);
  if (code != null && code >= 95) return { icon: '⛈️', label: 'tormenta', rain: 'heavy' };
  if (code != null && ((code >= 71 && code <= 77) || code === 85 || code === 86)) return { icon: '❄️', label: 'nieve', rain };
  if (rain === 'heavy') return { icon: RAIN_ICON.heavy, label: RAIN_LABEL.heavy, rain };
  if (rain === 'light') return { icon: RAIN_ICON.light, label: RAIN_LABEL.light, rain };
  if (code == null) return null;
  if (code === 0) return { icon: '☀️', label: 'despejado', rain: null };
  if (code <= 2) return { icon: '🌤️', label: 'algo de nubes', rain: null };
  if (code === 3) return { icon: '☁️', label: 'nublado', rain: null };
  if (code === 45 || code === 48) return { icon: '🌫️', label: 'niebla', rain: null };
  if (code >= 51) return { icon: '🌂', label: 'posible llovizna', rain: null };
  return { icon: '☁️', label: 'nublado', rain: null };
}

// Respuesta de la previsión -> [{date:'YYYY-MM-DD', precip, prob, code}]
export function parseForecast(json) {
  const d = json?.daily;
  if (!d || !Array.isArray(d.time)) return [];
  return d.time.map((date, i) => ({
    date: String(date),
    precip: d.precipitation_sum?.[i] ?? null,
    prob: d.precipitation_probability_max?.[i] ?? null,
    code: d.weather_code?.[i] ?? null,
  }));
}

// Respuesta del buscador de ciudades -> [{name, lat, lon, region, country, label}]
export function parseGeocoding(json) {
  const list = Array.isArray(json?.results) ? json.results : [];
  return list
    .filter((r) => r && r.name && isFinite(r.latitude) && isFinite(r.longitude))
    .map((r) => {
      const c = { name: String(r.name), lat: Number(r.latitude), lon: Number(r.longitude), region: r.admin1 || '', country: r.country || '' };
      return { ...c, label: cityLabel(c) };
    });
}

// 'Santiago de Compostela · Galicia, España'
export function cityLabel(c) {
  const where = [c.region, c.country].filter(Boolean).join(', ');
  return where ? c.name + ' · ' + where : c.name;
}

// Identificador estable de una ciudad: sus coordenadas redondeadas.
export function cityId(c) {
  return Number(c.lat).toFixed(3) + ',' + Number(c.lon).toFixed(3);
}

// Ciudad activa según los ajustes (o la primera de la lista), o null si no hay ninguna.
export function activeCity(prefs) {
  const list = Array.isArray(prefs?.weatherCities) ? prefs.weatherCities : [];
  if (!list.length) return null;
  return list.find((c) => cityId(c) === prefs.weatherCityId) || list[0];
}

// ¿Hay que descargar otra vez? Sin caché, de otra ciudad o con 3 horas o más.
export function needsRefresh(cache, city, now = Date.now()) {
  if (!city) return false;
  if (!cache || !cache.city || !Array.isArray(cache.days)) return true;
  if (cityId(cache.city) !== cityId(city)) return true;
  return !(now - (cache.fetchedAt || 0) < REFRESH_MS);
}

// Días de la caché que valen para esta ciudad (vacío si es de otra o demasiado vieja).
export function usableForecast(cache, city, now = Date.now()) {
  if (!cache || !city || !cache.city || !Array.isArray(cache.days)) return [];
  if (cityId(cache.city) !== cityId(city)) return [];
  if (now - (cache.fetchedAt || 0) > MAX_AGE_MS) return [];
  return cache.days;
}

// Qué días del calendario llevan icono del tiempo. Solo hoy (si aún no he tocado ni contado)
// y los días que vienen; los pasados y los ya tocados solo enseñan el dinero.
// days: [{date, precip, prob, code}]. isPlayed(key) -> bool.
// Devuelve Map 'YYYY-MM-DD' -> {icon, label, rain: 'heavy' | 'light' | null}.
export function weatherMarks(days, todayKey, isPlayed = () => false) {
  const out = new Map();
  for (const d of days || []) {
    if (!d?.date || d.date < todayKey) continue;
    if (isPlayed(d.date)) continue;
    const sky = skyOf(d);
    if (sky) out.set(d.date, sky);
  }
  return out;
}

export function forecastUrl(city) {
  return 'https://api.open-meteo.com/v1/forecast?latitude=' + Number(city.lat).toFixed(4) + '&longitude=' + Number(city.lon).toFixed(4)
    + '&daily=precipitation_sum,precipitation_probability_max,weather_code&timezone=auto&forecast_days=7';
}

export function geocodingUrl(name) {
  return 'https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(String(name).trim()) + '&count=5&language=es&format=json';
}

// ======================================================================
// Red y caché
// ======================================================================

async function fetchJSON(url, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    // Sin cookies ni referer: solo la consulta.
    const res = await fetch(url, { signal: ctl.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// Busca ciudades por nombre. Lanza error si no hay conexión (lo enseña Ajustes).
export async function searchCities(name) {
  if (!String(name || '').trim()) return [];
  return parseGeocoding(await fetchJSON(geocodingUrl(name)));
}

export function getWeatherCache() { return getKV(KV_KEY, null); }

let inflight = null;
let again = false; // se ha pedido otra vez mientras bajaba (p. ej. ha cambiado la ciudad)
let lastTry = { at: 0, id: null };

// Actualiza la previsión si toca. Se llama sin esperar (no frena el arranque).
// Si no hay conexión o falla, se queda la caché vieja sin avisar.
// Al guardar, db.js emite 'change' {store:'kv', id:'weather'} y el calendario se redibuja.
export function refreshWeather() {
  if (inflight) { again = true; return inflight; }
  inflight = (async () => {
    try {
      const city = activeCity(await getPrefs());
      if (!city) return;
      const cache = await getWeatherCache();
      const now = Date.now();
      if (!needsRefresh(cache, city, now)) return;
      const id = cityId(city);
      if (lastTry.id === id && now - lastTry.at < RETRY_MS) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      lastTry = { at: now, id };
      const days = parseForecast(await fetchJSON(forecastUrl(city)));
      if (!days.length) return;
      // Puede haber cambiado la ciudad mientras bajaba: entonces no se guarda.
      if (cityId(activeCity(await getPrefs()) || {}) !== id) return;
      await setKV(KV_KEY, { fetchedAt: Date.now(), city: { name: city.name, lat: city.lat, lon: city.lon }, days });
    } catch (e) {
      // Silencio: sin conexión o el servicio no responde. Vale la caché que hubiera.
    } finally {
      inflight = null;
      // Si mientras tanto se cambió de ciudad, se baja la nueva (needsRefresh y lastTry evitan bucles).
      if (again) { again = false; setTimeout(refreshWeather, 0); }
    }
  })();
  return inflight;
}
