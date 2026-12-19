// Prueba de la previsión de lluvia (weather.js) y de las filas del calendario con días ocultos.
// Ejecutar: node app/test/weather.test.mjs
import {
  rainLevel, parseForecast, parseGeocoding, cityId, activeCity, needsRefresh, usableForecast, weatherMarks,
  forecastUrl, geocodingUrl, REFRESH_MS, MAX_AGE_MS, QUICK_CITIES,
} from '../js/weather.js';

// ui.js toca window al cargarse: lo simulamos para importar calendar.js.
globalThis.window ??= { addEventListener() {} };
const C = await import('../js/calendar.js');

let fails = 0;
let checks = 0;
function ok(cond, msg) {
  checks++;
  if (!cond) { fails++; console.log('FALLO: ' + msg); }
}

// 1. Clasificar la lluvia
ok(rainLevel({ precip: 0, prob: 10, code: 1 }) === null, 'sin lluvia: nada');
ok(rainLevel({ precip: 0.5, prob: 59, code: 3 }) === null, '0,5 mm y 59 %: nada');
ok(rainLevel({ precip: 1, prob: 0, code: 3 }) === 'light', '1 mm: algo de lluvia');
ok(rainLevel({ precip: 0, prob: 60, code: 3 }) === 'light', '60 %: algo de lluvia');
ok(rainLevel({ precip: 4.9, prob: 90, code: 61 }) === 'light', '4,9 mm con lluvia débil: algo de lluvia');
ok(rainLevel({ precip: 5, prob: 0, code: 0 }) === 'heavy', '5 mm: lluvia fuerte');
for (const code of [63, 65, 81, 82, 95, 96, 97, 98, 99]) ok(rainLevel({ precip: 0, prob: 0, code }) === 'heavy', 'código ' + code + ': lluvia fuerte');
ok(rainLevel({ precip: null, prob: null, code: null }) === null, 'datos vacíos: nada');
ok(rainLevel(null) === null, 'sin día: nada');

// 2. Leer las respuestas de Open-Meteo
{
  const days = parseForecast({ daily: {
    time: ['2026-12-18', '2026-12-19'],
    precipitation_sum: [0, 7.2], precipitation_probability_max: [5, 95], weather_code: [1, 65],
  } });
  ok(days.length === 2 && days[1].date === '2026-12-19' && days[1].precip === 7.2 && days[1].prob === 95 && days[1].code === 65, 'parseForecast lee los días');
  ok(parseForecast({}).length === 0 && parseForecast(null).length === 0, 'parseForecast sin datos: lista vacía');
  const geo = parseGeocoding({ results: [
    { name: 'Santiago de Compostela', latitude: 42.88, longitude: -8.54, admin1: 'Galicia', country: 'España' },
    { name: 'Roto' },
  ] });
  ok(geo.length === 1 && geo[0].label === 'Santiago de Compostela · Galicia, España', 'parseGeocoding con región y país');
  ok(parseGeocoding({}).length === 0, 'parseGeocoding sin resultados');
}

// 3. Solo sale la ciudad o sus coordenadas
{
  const u = forecastUrl({ name: 'Oviedo', lat: 43.3603, lon: -5.8448 });
  ok(u.startsWith('https://api.open-meteo.com/v1/forecast?latitude=43.3603&longitude=-5.8448&'), 'URL de previsión con coordenadas');
  ok(u.includes('forecast_days=7') && u.includes('timezone=auto') && u.includes('precipitation_probability_max'), 'URL de previsión con los datos diarios');
  ok(!/Oviedo/.test(u), 'la previsión no lleva el nombre');
  const g = geocodingUrl('Santiago de Compostela');
  ok(g === 'https://geocoding-api.open-meteo.com/v1/search?name=Santiago%20de%20Compostela&count=5&language=es&format=json', 'URL del buscador');
}

// 4. Ciudad activa y caché
{
  const ov = QUICK_CITIES[0]; const sc = QUICK_CITIES[1];
  ok(activeCity({ weatherCities: [] }) === null, 'sin ciudades: ninguna activa');
  ok(activeCity({ weatherCities: [ov, sc], weatherCityId: cityId(sc) }) === sc, 'activa por id');
  ok(activeCity({ weatherCities: [ov, sc], weatherCityId: 'x' }) === ov, 'id perdido: la primera');
  const now = 1_800_000_000_000;
  const cache = { fetchedAt: now - 1000, city: ov, days: [{ date: '2026-12-18' }] };
  ok(needsRefresh(null, ov, now), 'sin caché: descargar');
  ok(!needsRefresh(cache, ov, now), 'caché reciente: no descargar');
  ok(needsRefresh({ ...cache, fetchedAt: now - REFRESH_MS }, ov, now), '3 horas: descargar');
  ok(needsRefresh(cache, sc, now), 'otra ciudad: descargar');
  ok(!needsRefresh(cache, null, now), 'sin ciudad: nada');
  ok(usableForecast(cache, ov, now).length === 1, 'caché vale para su ciudad');
  ok(usableForecast(cache, sc, now).length === 0, 'caché de otra ciudad no vale');
  ok(usableForecast({ ...cache, fetchedAt: now - MAX_AGE_MS - 1 }, ov, now).length === 0, 'caché de hace más de 2 días no vale');
}

// 5. Qué días llevan icono
{
  const days = [
    { date: '2026-12-17', precip: 20, prob: 100, code: 65 }, // ayer: nunca
    { date: '2026-12-18', precip: 2, prob: 70, code: 61 },   // hoy
    { date: '2026-12-19', precip: 9, prob: 95, code: 63 },
    { date: '2026-12-20', precip: 0, prob: 10, code: 1 },
    { date: '2026-12-21', precip: 0, prob: 65, code: 3 },
  ];
  const m = weatherMarks(days, '2026-12-18');
  ok(!m.has('2026-12-17'), 'día pasado: sin icono');
  ok(m.get('2026-12-18')?.rain === 'light', 'hoy sin tocar: icono');
  ok(m.get('2026-12-19')?.rain === 'heavy', 'mañana lluvia fuerte');
  ok(m.has('2026-12-20') && !m.get('2026-12-20').rain, 'día seco: sale su tiempo, sin lluvia');
  ok(m.get('2026-12-21')?.rain === 'light', 'probabilidad alta: algo de lluvia');
  const m2 = weatherMarks(days, '2026-12-18', (k) => k === '2026-12-18');
  ok(!m2.has('2026-12-18') && m2.has('2026-12-19'), 'hoy ya tocado: solo el dinero');
  ok(weatherMarks([], '2026-12-18').size === 0 && weatherMarks(null, '2026-12-18').size === 0, 'sin previsión: nada');
}

// 6. Calendario: días ocultos y total semanal (diciembre de 2026 empieza en martes)
{
  const day = (key, cents) => [key, { key, cents, counts: 1, sessions: 0 }];
  const days = new Map([
    day('2026-12-01', 1000),  // martes, semana 1
    day('2026-12-06', 2500),  // domingo, semana 1
    day('2026-12-07', 4830),  // lunes, semana 2
    day('2026-12-13', 700),   // domingo, semana 2
  ]);
  const all = C.monthWeeks(2026, 11, days, new Set());
  ok(all.length === 5, 'diciembre 2026: 5 semanas');
  ok(all[0].cells.length === 7 && all[0].cells[0] === null && all[0].cells[1] === 1, 'semana 1 empieza en martes');
  ok(all[0].cents === 3500 && all[1].cents === 5530, 'totales semanales');
  ok(all[2].cents === 0 && !all[2].counted, 'semana sin dinero');
  const noSun = C.monthWeeks(2026, 11, days, C.normHiddenDays([6]));
  ok(noSun[0].cells.length === 6 && noSun[0].cents === 3500, 'domingo oculto: 6 columnas y su dinero sigue sumando');
  ok(noSun[0].hiddenCents === 2500 && noSun[1].hiddenCents === 700, 'cuánto viene de días ocultos');
  ok(noSun.reduce((a, w) => a + w.cents, 0) === 9030, 'la suma de semanas es el total del mes');
  // Febrero de 2026 empieza en domingo: con el domingo oculto la primera fila solo sale si tiene dinero.
  ok(C.monthWeeks(2026, 1, new Map(), C.normHiddenDays([6]))[0].cells[0] === 2, 'fila sin días visibles ni dinero: fuera');
  ok(C.monthWeeks(2026, 1, new Map([day('2026-02-01', 500)]), C.normHiddenDays([6]))[0].cents === 500, 'fila sin días visibles pero con dinero: se queda');
  ok(C.normHiddenDays([0, 1, 2, 3, 4, 5, 6]).size === 0, 'no se pueden ocultar los 7');
  ok(C.normHiddenDays(['5', 9, -1, 5]).size === 1, 'limpia valores raros');
  { const a = C.cellAmount(10493), b = C.cellAmount(5000), k = C.cellAmount(123456);
    ok(a.euros === '104' && a.cents === '93' && b.cents === '00' && k.euros === '1,2k' && k.cents === '', 'cifra del día: euros y céntimos pequeños, k desde 1.000'); }
  { const a = C.cellAmount(99949), b = C.cellAmount(99950);
    ok(a.euros === '999' && a.cents === '49' && b.euros === '1,0k' && b.cents === '', 'cifra del día: el k empieza en 999,50 €'); }
  ok(C.weekAmount(31250) === '313' && C.weekAmount(0) === '0' && C.weekAmount(123456) === '1,2k', 'formato del total semanal');
}

// 7. Icono del cielo de cada día
{
  const W = await import('../js/weather.js');
  ok(W.skyOf({ precip: 0, prob: 0, code: 0 }).icon === '☀️', 'despejado: sol');
  ok(W.skyOf({ precip: 0, prob: 10, code: 3 }).icon === '☁️', 'nublado: nube');
  ok(W.skyOf({ precip: 0, prob: 36, code: 45 }).icon === '🌫️', 'niebla');
  ok(W.skyOf({ precip: 0.6, prob: 48, code: 53 }).label === 'posible llovizna', 'llovizna floja: aviso suave');
  ok(W.skyOf({ precip: 31, prob: 100, code: 63 }).rain === 'heavy', 'mucha lluvia: lluvia fuerte');
  ok(W.skyOf({ precip: 0, prob: 0, code: 95 }).icon === '⛈️', 'tormenta');
  ok(W.skyOf({ precip: null, prob: null, code: null }) === null, 'sin datos: nada');
}

console.log(`${checks - fails}/${checks} comprobaciones bien`);
if (fails) process.exit(1);
