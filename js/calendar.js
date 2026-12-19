// Calendario de lo ganado (dentro de Caja): mes tipo Skyscanner, vista de año y resumen del día.
// También registra las secciones "Calendario" y "Tiempo" de Ajustes.
import {
  h, clear, openSheet, segmented, toast, fmtEuro, fmtClock, fmtDur, fmtHours, fmtNum,
  MONTHS_LONG, DAYS_LONG,
} from './ui.js';
import { on, debounceFrame } from './bus.js';
import { moneyIcon, cbNodes } from './icons.js';
import {
  getAll, byKey, getPrefs, setPrefs, sessionsBetween, passesBetween, notesBetween,
} from './db.js';
import { registerSettingsSection } from './settings.js';
import {
  activeCity, cityId, cityLabel, getWeatherCache, refreshWeather, searchCities, usableForecast, weatherMarks,
  QUICK_CITIES, skyOf,
} from './weather.js';
import {
  BILLS, COINS, countTotals, num, dayKey, dayRange, placePath, people, sessionDurationMs, denomLabel, rate as perHourRate, manualMsOf,
} from './model.js';

// ======================================================================
// Lógica pura (probada en test/caja.test.mjs)
// ======================================================================

const HOUR = 3600000;

export function cap(s) { return s ? s[0].toUpperCase() + s.slice(1) : ''; }

// '1,5' | '1.5' | '1:30' | '90m' -> horas (número) o null
export function parseHours(str) {
  const s = String(str ?? '').trim().replace(/\s+/g, '').toLowerCase();
  if (!s) return null;
  let m = s.match(/^(\d+):(\d{1,2})$/);
  if (m) return Number(m[1]) + Number(m[2]) / 60;
  m = s.match(/^(\d+)(?:min|m)$/);
  if (m) return Number(m[1]) / 60;
  const n = Number(s.replace(/h$/, '').replace(',', '.'));
  return isFinite(n) && n >= 0 ? n : null;
}

// '48,30' | '48.30' | '1.234,50 €' | '48' -> céntimos o null
export function parseEuroToCents(str) {
  let s = String(str ?? '').replace(/[€\s]/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  if (!isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

// Céntimos por hora (o null si hay menos de 15 min: model.MIN_RATE_MS).
export function centsPerHour(cents, ms) {
  const r = perHourRate(cents, ms);
  return r == null ? null : Math.round(r);
}

// Euros por hora, por persona y por pase de un recuento.
// session: sesión enlazada o null. passes: pases de esa sesión.
export function countRates(count, session, passes = []) {
  const total = countTotals(count).total;
  let hoursMs = 0;
  if (session) hoursMs = sessionDurationMs(session);
  else if (num(count?.manualHours) > 0) hoursMs = num(count.manualHours) * HOUR;
  const ppl = passes.reduce((a, p) => a + people(p), 0);
  const bills = passes.reduce((a, p) => a + num(p.bills), 0);
  return {
    total,
    hoursMs,
    people: ppl,
    bills,
    passes: passes.length,
    perHour: centsPerHour(total, hoursMs),
    perPerson: session && ppl ? Math.round(total / ppl) : null,
    perPass: session && passes.length ? Math.round(total / passes.length) : null,
  };
}

// Junta recuentos y sesiones por día.
// Devuelve Map 'YYYY-MM-DD' -> {cents, counts, sessions, sessionMs, manualMs, hoursMs, missingCount}
export function aggregateDays(counts, sessions, now = Date.now()) {
  const days = new Map();
  const get = (k) => {
    let d = days.get(k);
    if (!d) { d = { key: k, cents: 0, counts: 0, sessions: 0, sessionMs: 0, manualMs: 0, hoursMs: 0, missingCount: false }; days.set(k, d); }
    return d;
  };
  const sessionIds = new Set(sessions.map((s) => s.id));
  const counted = new Set();
  const unlinkedCountDays = new Set();
  for (const c of counts) {
    if (!c?.date) continue;
    const d = get(c.date);
    d.cents += countTotals(c).total;
    d.counts++;
    if (c.sessionId && sessionIds.has(c.sessionId)) counted.add(c.sessionId);
    else {
      unlinkedCountDays.add(c.date);
      d.manualMs += manualMsOf(c, sessionIds);
    }
  }
  for (const s of sessions) {
    const d = get(dayKey(s.startedAt));
    d.sessions++;
    d.sessionMs += sessionDurationMs(s, now);
    if (!counted.has(s.id) && !unlinkedCountDays.has(d.key) && s.endedAt) d.missingCount = true;
  }
  for (const d of days.values()) d.hoursMs = d.sessionMs + d.manualMs;
  return days;
}

// Resumen de un conjunto de días (mes o año).
// La media €/h solo cuenta días que tienen dinero y horas, para no mezclar.
export function summarize(dayList) {
  let cents = 0; let hoursMs = 0; let played = 0; let rateCents = 0; let rateMs = 0;
  for (const d of dayList) {
    if (!d.counts && !d.sessions) continue;
    played++;
    cents += d.cents;
    hoursMs += d.hoursMs;
    if (d.counts && d.hoursMs > 0) { rateCents += d.cents; rateMs += d.hoursMs; }
  }
  return { cents, hoursMs, played, perHour: centsPerHour(rateCents, rateMs) };
}

export function monthPrefix(year, month) { return year + '-' + String(month + 1).padStart(2, '0'); }

export function daysOfMonth(days, year, month) {
  const p = monthPrefix(year, month) + '-';
  return [...days.values()].filter((d) => d.key.startsWith(p));
}

export function daysOfYear(days, year) {
  const p = year + '-';
  return [...days.values()].filter((d) => d.key.startsWith(p));
}

// Rejilla mensual con la semana empezando en lunes. Devuelve semanas de 7 celdas (número de día o null).
export function monthGrid(year, month) {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() + 6) % 7; // lunes = 0
  const n = new Date(year, month + 1, 0).getDate();
  const cells = Array(lead).fill(null);
  for (let i = 1; i <= n; i++) cells.push(i);
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

// Días ocultos (prefs.calHiddenDays): números 0 = lunes … 6 = domingo, como las columnas de monthGrid.
// Limpia el valor guardado y nunca deja ocultos los 7.
export function normHiddenDays(v) {
  const set = new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6));
  return set.size >= 7 ? new Set() : set;
}

// Filas del mes con los días ocultos quitados y el total de cada semana (lunes a domingo, solo días de este mes).
// Los días ocultos no se ven pero su dinero sí suma en el total semanal (hiddenCents dice cuánto).
// Devuelve [{cells:[número|null] (solo columnas visibles), cents, hiddenCents, counted}]; quita las filas sin
// ningún día visible del mes y sin dinero.
export function monthWeeks(year, month, days, hidden = new Set()) {
  const hid = hidden instanceof Set ? hidden : normHiddenDays(hidden);
  const prefix = monthPrefix(year, month) + '-';
  const out = [];
  for (const week of monthGrid(year, month)) {
    let cents = 0; let hiddenCents = 0; let counted = false; let visible = 0;
    week.forEach((n, i) => {
      if (n == null) return;
      if (!hid.has(i)) visible++;
      const d = days.get(prefix + String(n).padStart(2, '0'));
      if (d && d.counts) {
        cents += d.cents; counted = true;
        if (hid.has(i)) hiddenCents += d.cents;
      }
    });
    if (!visible && !counted) continue;
    out.push({ cells: week.filter((_, i) => !hid.has(i)), cents, hiddenCents, counted });
  }
  return out;
}

// Total de la semana para la columna estrecha: euros redondeados ('313', '1,2k').
export function weekAmount(cents) {
  const e = cents / 100;
  if (Math.round(e) >= 10000) return fmtNum(Math.round(e / 1000)) + 'k';
  if (Math.round(e) >= 1000) return fmtNum(Math.floor(Math.round(e) / 100) / 10, 1) + 'k';
  return fmtNum(Math.round(e), 0);
}

// Devuelve una función valor -> nivel de calor 0..4 según los cuantiles de los valores (> 0).
export function heatScale(values) {
  const sorted = values.map(Number).filter((v) => v > 0).sort((a, b) => a - b);
  const n = sorted.length;
  return (x) => {
    const v = Number(x);
    if (!v || v <= 0 || !n) return 0;
    if (n === 1) return 4;
    let rank = 0;
    while (rank < n && sorted[rank] < v) rank++;
    const p = Math.min(rank, n - 1) / (n - 1);
    return 1 + Math.min(3, Math.floor(p * 4));
  };
}

// Canciones de un día: veces, personas, media por pase. Ordenadas por media (mayor primero).
export function songSummary(passes) {
  const map = new Map();
  for (const p of passes) {
    const k = p.songId || p.songName;
    let s = map.get(k);
    if (!s) { s = { songId: p.songId, name: p.songName || '¿?', times: 0, people: 0, bills: 0 }; map.set(k, s); }
    s.times++;
    s.people += people(p);
    s.bills += num(p.bills);
  }
  const list = [...map.values()].map((s) => ({ ...s, avg: s.times ? s.people / s.times : 0 }));
  list.sort((a, b) => b.avg - a.avg || b.times - a.times || a.name.localeCompare(b.name, 'es'));
  return list;
}

// '48,30' sin símbolo y sin decimales si es redondo y muy grande (para que quepa en la celda)
// Dinero de la casilla del día, como en las etiquetas de precio: euros grandes y céntimos pequeños
// arriba (104⁹³). Desde 1.000 € se acorta con k (1,2k), como en las apps de bancos.
// Devuelve {euros, cents} (cents '' si no van).
export function cellAmount(cents) {
  const c = Math.round(cents);
  if (c >= 99950) return { euros: weekAmount(c), cents: '' };
  return { euros: fmtNum(Math.floor(c / 100), 0), cents: String(c % 100).padStart(2, '0') };
}

// ======================================================================
// Interfaz
// ======================================================================

const WEEK = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
const lazyCaja = () => import('./caja.js');
const lazyEditors = () => import('./editors.js');

async function loadData(year) {
  const [counts, sessions] = await Promise.all([
    getAll('counts'),
    sessionsBetween(new Date(year - 1, 11, 1).getTime(), new Date(year + 1, 1, 1).getTime() - 1),
  ]);
  return aggregateDays(counts, sessions);
}

export async function mountCalendar(el) {
  const now = new Date();
  const state = { view: 'month', year: now.getFullYear(), month: now.getMonth() };
  const root = h('div', { class: 'cal' });
  el.append(root);

  const move = (delta) => {
    if (state.view === 'year') state.year += delta;
    else {
      const d = new Date(state.year, state.month + delta, 1);
      state.year = d.getFullYear(); state.month = d.getMonth();
    }
    render();
  };

  // Deslizar para cambiar de mes o de año
  let sx = null; let sy = null;
  root.addEventListener('touchstart', (e) => {
    if (!e.target.closest('.cal-swipe')) { sx = null; return; }
    sx = e.touches[0].clientX; sy = e.touches[0].clientY;
  }, { passive: true });
  root.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx; const dy = e.changedTouches[0].clientY - sy;
    sx = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) move(dx < 0 ? 1 : -1);
  }, { passive: true });

  let renderSeq = 0;
  async function render() {
    const seq = ++renderSeq;
    const prefs = await getPrefs();
    const [days, wxCache] = await Promise.all([loadData(state.year), getWeatherCache().catch(() => null)]);
    if (seq !== renderSeq) return;
    const scope = prefs.calHeatScope === 'year' ? 'year' : 'month';
    const hidden = normHiddenDays(prefs.calHiddenDays);
    const wxDays = usableForecast(wxCache, activeCity(prefs));
    clear(root);

    const title = state.view === 'year'
      ? String(state.year)
      : cap(MONTHS_LONG[state.month]) + ' ' + state.year;
    root.append(h('div', { class: 'cal-nav' },
      h('button', { class: 'btn cal-arrow', 'aria-label': state.view === 'year' ? 'Año anterior' : 'Mes anterior', onclick: () => move(-1) }, '‹'),
      h('button', {
        class: 'cal-title', 'aria-label': state.view === 'year' ? 'Volver al mes' : 'Ver el año',
        onclick: () => { state.view = state.view === 'year' ? 'month' : 'year'; render(); },
      }, title),
      h('button', { class: 'btn cal-arrow', 'aria-label': state.view === 'year' ? 'Año siguiente' : 'Mes siguiente', onclick: () => move(1) }, '›')));

    root.append(segmented([{ value: 'month', label: 'Mes' }, { value: 'year', label: 'Año' }], state.view, (v) => { state.view = v; render(); }));

    if (state.view === 'year') renderYear(days);
    else renderMonth(days, scope, hidden, wxDays);
  }

  function summaryCard(sum, label) {
    return h('div', { class: 'card cal-summary' },
      h('div', { class: 'cal-total' },
        h('span', { class: 'muted small' }, label),
        h('span', { class: 'cal-total-num num' }, fmtEuro(sum.cents))),
      h('div', { class: 'cal-stats' },
        stat(String(sum.played), sum.played === 1 ? 'día tocado' : 'días tocados'),
        stat(fmtHours(sum.hoursMs), 'tocadas'),
        stat(sum.perHour == null ? '–' : fmtEuro(sum.perHour), 'por hora')));
  }

  function renderMonth(days, scope, hidden, wxDays) {
    const monthDays = daysOfMonth(days, state.year, state.month);
    const sum = summarize(monthDays);
    root.append(summaryCard(sum, 'Total de ' + MONTHS_LONG[state.month]));

    const scaleDays = scope === 'year' ? daysOfYear(days, state.year) : monthDays;
    const level = heatScale(scaleDays.map((d) => d.cents));
    const today = dayKey(Date.now());
    const prefix = monthPrefix(state.year, state.month) + '-';
    // Tiempo: solo hoy (si aún no he tocado ni contado) y los días que vienen.
    const wx = weatherMarks(wxDays, today, (k) => { const d = days.get(k); return !!(d && (d.counts || d.sessions)); });

    const cols = [0, 1, 2, 3, 4, 5, 6].filter((i) => !hidden.has(i));
    const grid = h('div', { class: 'cal-grid cal-swipe', role: 'grid', style: '--cal-cols:' + cols.length });
    for (const i of cols) grid.append(h('div', { class: 'cal-wd' }, WEEK[i]));
    grid.append(h('div', { class: 'cal-wd cal-wk-head', title: 'Total de la semana' }, 'Sem.'));
    let anyHiddenMoney = false;
    for (const week of monthWeeks(state.year, state.month, days, hidden)) {
      for (const n of week.cells) {
        if (n == null) { grid.append(h('div', { class: 'cal-cell cal-blank' })); continue; }
        const key = prefix + String(n).padStart(2, '0');
        const d = days.get(key);
        const lv = d ? level(d.cents) : 0;
        const played = d && (d.counts || d.sessions);
        const sky = wx.get(key);
        const label = n + ' de ' + MONTHS_LONG[state.month] + (d && d.counts ? ': ' + fmtEuro(d.cents) : played ? ': tocado, sin contar' : '')
          + (sky ? ', previsión: ' + sky.label : '');
        grid.append(h('button', {
          class: 'cal-cell heat-' + lv + (key === today ? ' today' : '') + (played ? ' played' : '') + (key > today ? ' future' : ''),
          'aria-label': label,
          onclick: () => openDaySheet(key),
        },
        d && d.counts
          ? (() => {
            const a = cellAmount(d.cents);
            return h('span', { class: 'cal-amt num' + (a.euros.length > 3 ? ' long' : '') }, a.euros,
              a.cents ? h('sup', { class: 'cal-cts', 'aria-hidden': 'true' }, a.cents) : null);
          })()
          : h('span', { class: 'cal-amt' + (sky ? ' cal-wx' + (sky.rain ? ' wx-rain' : '') : ''), title: sky ? 'Previsión: ' + sky.label : null }, sky ? sky.icon : ''),
        h('span', { class: 'cal-day num' }, String(n)),
        d && d.missingCount ? h('span', { class: 'cal-mark', title: 'Sesión sin recuento' }) : null));
      }
      const extra = week.hiddenCents > 0;
      if (extra) anyHiddenMoney = true;
      grid.append(h('div', {
        class: 'cal-wk num' + (week.counted ? ' has' : ''),
        'aria-label': week.counted ? 'Semana: ' + fmtEuro(week.cents) + (extra ? ', con ' + fmtEuro(week.hiddenCents) + ' de días ocultos' : '') : 'Semana sin dinero',
      }, week.counted
        ? h('span', { class: 'cal-wk-pill' },
          h('span', {}, weekAmount(week.cents), extra ? h('span', { class: 'cal-wk-extra', 'aria-hidden': 'true' }, '*') : null),
          h('span', { class: 'cal-wk-eur', 'aria-hidden': 'true' }, '€'))
        : ''));
    }
    root.append(grid);

    root.append(h('div', { class: 'cal-legend' },
      h('span', { class: 'small muted' }, 'Color según'),
      segmented([{ value: 'month', label: 'el mes' }, { value: 'year', label: 'el año' }], scope, (v) => setPrefs({ calHeatScope: v })),
    ));
    root.append(h('p', { class: 'small muted cal-hint' },
      h('span', { class: 'cal-mark inline' }), ' sesión sin recuento. Toca un día para ver su resumen.',
      wx.size ? ' Los iconos son el tiempo previsto: toca el día para verlo en detalle.' : '',
      anyHiddenMoney ? ' * la semana incluye dinero de días ocultos.' : ''));
  }

  function renderYear(days) {
    const yearDays = daysOfYear(days, state.year);
    root.append(summaryCard(summarize(yearDays), 'Total de ' + state.year));
    const months = [];
    for (let m = 0; m < 12; m++) months.push(summarize(daysOfMonth(days, state.year, m)));
    const level = heatScale(months.map((s) => s.cents));
    const grid = h('div', { class: 'cal-year cal-swipe' });
    months.forEach((s, m) => {
      grid.append(h('button', {
        class: 'cal-month heat-' + level(s.cents),
        'aria-label': MONTHS_LONG[m] + ': ' + fmtEuro(s.cents),
        onclick: () => { state.month = m; state.view = 'month'; render(); },
      },
      h('span', { class: 'cal-month-name' }, cap(MONTHS_LONG[m])),
      h('span', { class: 'cal-month-amt num' }, s.played ? fmtEuro(s.cents) : ''),
      h('span', { class: 'cal-month-sub small' }, s.played ? s.played + (s.played === 1 ? ' día' : ' días') + ' · ' + fmtHours(s.hoursMs) : '')));
    });
    root.append(grid);
  }

  // Se filtra antes de agrupar por frame: si no, un cambio de 'kv' taparía uno de 'counts' en el mismo frame.
  const reRender = debounceFrame(() => render());
  on('change', (c) => {
    if (!c || ['counts', 'sessions', 'passes'].includes(c.store) || (c.store === 'kv' && c.id === 'weather')) reRender();
  });
  on('prefs', () => { render(); refreshWeather(); });
  on('tab', (t) => { if (t === 'caja') { render(); refreshWeather(); } });
  await render();
  refreshWeather();
}

function stat(value, label) {
  return h('div', { class: 'cal-stat' }, h('span', { class: 'cal-stat-num num' }, value), h('span', { class: 'small muted' }, label));
}

// ---------- Resumen del día ----------

export function openDaySheet(key) {
  const [start, end] = dayRange(key);
  const d = new Date(start);
  const title = cap(DAYS_LONG[d.getDay()]) + ' ' + d.getDate() + ' de ' + MONTHS_LONG[d.getMonth()] + (d.getFullYear() !== new Date().getFullYear() ? ' de ' + d.getFullYear() : '');
  const wrap = h('div', { class: 'day' });
  let lastSessionId = null; let lastPlaceId = null;
  const sheet = openSheet({
    title, body: wrap, full: true,
    actions: [
      h('button', { class: 'btn', onclick: async () => (await lazyEditors()).openNoteEditor(null, { sessionId: lastSessionId, placeId: lastPlaceId }) }, '+ Nota'),
      h('button', { class: 'btn btn-primary', onclick: async () => (await lazyCaja()).openCountEditor({ date: key }) }, 'Contar caja'),
    ],
    onClose: () => { off(); urls.forEach((u) => URL.revokeObjectURL(u)); },
  });
  const urls = [];
  let seq = 0;

  async function render() {
    const my = ++seq;
    const [sessions, passes, notes, counts, places, wxCache, prefs] = await Promise.all([
      sessionsBetween(start, end), passesBetween(start, end), notesBetween(start, end),
      byKey('counts', 'date', key), getAll('places'),
      getWeatherCache().catch(() => null), getPrefs(),
    ]);
    if (my !== seq) return;
    const placesById = new Map(places.map((p) => [p.id, p]));
    const sessionById = new Map(sessions.map((s) => [s.id, s]));
    counts.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const last = sessions[sessions.length - 1];
    lastSessionId = last?.id || null;
    lastPlaceId = last ? (passes.filter((p) => p.sessionId === last.id).pop()?.placeId || last.placeId) : null;

    urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    clear(wrap);

    // Tiempo previsto (hoy y días que vienen, si hay ciudad puesta en Ajustes).
    if (key >= dayKey(Date.now())) {
      const city = activeCity(prefs);
      const fc = usableForecast(wxCache, city).find((x) => x.date === key);
      const sky = skyOf(fc);
      if (sky) {
        const bits = [];
        if (fc.prob != null) bits.push(Math.round(fc.prob) + ' % de lluvia');
        if (fc.precip) bits.push(fmtNum(fc.precip, 1) + ' mm');
        wrap.append(h('div', { class: 'card day-wx' },
          h('span', { class: 'day-wx-icon', 'aria-hidden': 'true' }, sky.icon),
          h('div', {},
            h('div', { class: 'day-wx-label' }, sky.label[0].toUpperCase() + sky.label.slice(1)),
            h('div', { class: 'small muted' }, [city.name, ...bits].join(' · ')))));
      }
    }

    const day = aggregateDays(counts, sessions).get(key);
    if (!day) {
      const today = dayKey(Date.now());
      wrap.append(h('p', { class: 'empty' }, key > today ? 'Este día aún no ha llegado.'
        : key === today ? 'Hoy aún no has tocado.'
        : 'Este día no tocaste. Si tienes el recuento apuntado, pulsa "Contar caja".'));
      if (notes.length) renderNotes(); // notas apuntadas sin sesión ni recuento: que no se pierdan
      return;
    }

    // Cabecera del día
    const coins = passes.reduce((a, p) => a + num(p.coins), 0);
    const bills = passes.reduce((a, p) => a + num(p.bills), 0);
    const ppl = coins + bills;
    const perHour = day.counts ? centsPerHour(day.cents, day.hoursMs) : null;
    wrap.append(h('div', { class: 'card day-head' },
      h('div', { class: 'cal-total' },
        h('span', { class: 'muted small' }, 'Ganado'),
        h('span', { class: 'cal-total-num num' }, day.counts ? fmtEuro(day.cents) : 'Sin contar')),
      h('div', { class: 'cal-stats' },
        stat(day.hoursMs ? fmtHours(day.hoursMs) : '–', 'tocadas'),
        stat(perHour == null ? '–' : fmtEuro(perHour), 'por hora'),
        stat(String(ppl), ppl === 1 ? 'persona' : 'personas')),
      passes.length ? h('p', { class: 'small muted day-people' },
        passes.length + (passes.length === 1 ? ' pase' : ' pases') + ' · ', cbNodes(coins, bills),
        day.counts && ppl ? ' · ' + fmtEuro(Math.round(day.cents / ppl)) + ' por persona' : '') : null));

    // Sesiones
    if (sessions.length) wrap.append(h('h3', { class: 'section-title' }, 'Sesiones'));
    for (const s of sessions) {
      const sp = passes.filter((p) => p.sessionId === s.id);
      const linked = counts.filter((c) => c.sessionId === s.id);
      const placeIds = [...new Set([s.placeId, ...sp.map((p) => p.placeId)].filter(Boolean))];
      const sPeople = sp.reduce((a, p) => a + people(p), 0);
      const sBills = sp.reduce((a, p) => a + num(p.bills), 0);
      const card = h('div', { class: 'card day-session' },
        h('div', { class: 'row' },
          h('div', { class: 'grow' },
            h('div', { class: 'day-session-title' }, cap(s.slot || ''), ' · ', fmtClock(s.startedAt), '–', s.endedAt ? fmtClock(s.endedAt) : 'en marcha'),
            h('div', { class: 'small muted' }, fmtDur(sessionDurationMs(s)), ' · ', sp.length + (sp.length === 1 ? ' pase' : ' pases'), ' · ', sPeople + ' pers.', sBills ? [' (' + sBills, moneyIcon('bill'), ')'] : null)),
          h('button', { class: 'btn btn-sm', onclick: async () => (await lazyEditors()).openSessionEditor(s.id) }, 'Editar')),
        placeIds.length
          ? h('div', { class: 'day-place' }, '📍 ', placeIds.map((id) => placePath(id, placesById) || 'Sitio borrado').join(' → '))
          : h('div', { class: 'day-place muted small' }, 'Sin sitio'));
      if (linked.length) {
        for (const c of linked) {
          const r = countRates(c, s, sp);
          card.append(h('div', { class: 'day-rates' },
            rate(fmtEuro(r.total), 'caja'),
            rate(r.perHour == null ? '–' : fmtEuro(r.perHour), '€/hora'),
            rate(r.perPerson == null ? '–' : fmtEuro(r.perPerson), '€/persona'),
            rate(r.perPass == null ? '–' : fmtEuro(r.perPass), '€/pase')));
        }
      } else if (s.endedAt) {
        card.append(h('button', { class: 'btn btn-block day-count-btn', onclick: async () => (await lazyCaja()).openCountEditor({ date: key, sessionId: s.id }) }, 'Contar caja de esta sesión'));
      }
      wrap.append(card);
    }

    // Dinero
    if (counts.length) wrap.append(h('h3', { class: 'section-title' }, 'Dinero'));
    for (const c of counts) {
      const t = countTotals(c);
      const s = c.sessionId ? sessionById.get(c.sessionId) : null;
      const sub = s
        ? 'Sesión de ' + (s.slot || '') + ' · ' + fmtClock(s.startedAt) + '–' + fmtClock(s.endedAt)
        : 'Sin sesión registrada' + (c.slot ? ' · ' + c.slot : '') + (c.manualHours ? ' · ' + fmtNum(c.manualHours, c.manualHours % 1 ? 2 : 0) + ' h' : '');
      const rows = [];
      if (!t.manual) {
        for (const den of [...BILLS, ...COINS]) {
          const n = Number(c.units?.[den] || 0);
          if (n) rows.push(h('div', { class: 'day-den' + (den >= 500 ? ' is-bill' : '') }, h('span', {}, n + ' × ' + denomLabel(den)), h('span', { class: 'num' }, fmtEuro(n * den))));
        }
      }
      let thumb = null;
      if (c.photo instanceof Blob) {
        const u = URL.createObjectURL(c.photo); urls.push(u);
        thumb = h('button', { class: 'count-thumb', 'aria-label': 'Ver foto', onclick: async () => (await lazyCaja()).openPhotoViewer(c.photo) }, h('img', { src: u, alt: 'Foto del recuento' }));
      }
      const rr = s ? null : countRates(c, null, []);
      wrap.append(h('div', { class: 'card day-count' },
        h('div', { class: 'row' },
          h('div', { class: 'grow' },
            h('div', { class: 'day-count-total num' }, fmtEuro(t.total)),
            h('div', { class: 'small muted' }, sub),
            rr && rr.perHour != null ? h('div', { class: 'small' }, fmtEuro(rr.perHour) + ' por hora') : null),
          thumb,
          h('button', { class: 'btn btn-sm', onclick: async () => (await lazyCaja()).openCountEditor({ id: c.id }) }, 'Editar')),
        t.manual
          ? h('div', { class: 'small muted' }, 'Solo total, sin desglose')
          : h('div', { class: 'day-split' },
            h('div', { class: 'day-split-tot' }, h('span', {}, 'Billetes'), h('span', { class: 'num' }, fmtEuro(t.bills))),
            h('div', { class: 'day-split-tot' }, h('span', {}, 'Monedas'), h('span', { class: 'num' }, fmtEuro(t.coins))),
            rows),
        c.note ? h('p', { class: 'day-note-text' }, c.note) : null));
    }

    // Canciones
    if (passes.length) {
      const songs = songSummary(passes);
      const best = songs[0]?.avg || 0;
      wrap.append(h('h3', { class: 'section-title' }, 'Canciones'));
      wrap.append(h('div', { class: 'card day-songs' },
        h('div', { class: 'day-song head small muted' }, h('span', {}, 'Canción'), h('span', {}, 'Veces'), h('span', {}, 'Pers./pase')),
        songs.map((s) => h('div', { class: 'day-song' + (s.avg === best && best > 0 ? ' best' : '') },
          h('span', { class: 'day-song-name' }, s.name),
          h('span', { class: 'num' }, s.times + '×'),
          h('span', { class: 'num' }, fmtNum(s.avg, 1) + (s.bills ? ' · ' + s.bills : ''), s.bills ? moneyIcon('bill') : null)))));

      const list = h('div', { class: 'day-passes' });
      passes.forEach((p, i) => list.append(h('button', { class: 'day-pass', onclick: async () => (await lazyEditors()).openPassEditor(p.id) },
        h('span', { class: 'day-pass-n num' }, '#' + (i + 1)),
        h('span', { class: 'grow day-pass-name' }, p.songName || '¿?'),
        h('span', { class: 'small muted num' }, fmtClock(p.startedAt)),
        h('span', { class: 'num day-pass-ppl' }, cbNodes(p.coins || 0, p.bills || 0)))));
      wrap.append(h('details', { class: 'day-details' }, h('summary', {}, 'Pases del día (' + passes.length + ') · toca para editar'), list));
    }

    renderNotes();

    // Notas
    function renderNotes() {
      wrap.append(h('h3', { class: 'section-title' }, 'Notas'));
      if (!notes.length) wrap.append(h('p', { class: 'small muted' }, 'Sin notas este día.'));
      for (const n of notes) {
        wrap.append(h('button', { class: 'card day-note', onclick: async () => (await lazyEditors()).openNoteEditor(n.id) },
          h('div', { class: 'small muted' }, fmtClock(n.at), n.placeId ? ' · ' + placePath(n.placeId, placesById) : ''),
          n.tags?.length ? h('div', { class: 'chips day-tags' }, n.tags.map((t) => h('span', { class: 'chip' }, t))) : null,
          n.text ? h('div', { class: 'day-note-text' }, n.text) : null));
      }
    }
  }

  const reRender = debounceFrame(() => render());
  const off = on('change', (c) => {
    if (!c || ['counts', 'sessions', 'passes', 'notes', 'places'].includes(c.store)) reRender();
  });
  render();
  return sheet;
}

function rate(value, label) {
  return h('div', { class: 'day-rate' }, h('span', { class: 'num day-rate-num' }, value), h('span', { class: 'small muted' }, label));
}

// ======================================================================
// Ajustes: días visibles del calendario y ciudad de la previsión
// ======================================================================

registerSettingsSection({
  id: 'calendario', title: 'Calendario', order: 70,
  async render(el) {
    const draw = async () => {
      const prefs = await getPrefs();
      const hidden = normHiddenDays(prefs.calHiddenDays);
      clear(el);
      el.append(h('p', { class: 'muted small' }, 'Días que se ven en el mes. Los que quites no salen, pero su dinero sigue sumando en la semana y en el mes.'));
      const box = h('div', { class: 'cal-days-set', role: 'group', 'aria-label': 'Días visibles' });
      WEEK.forEach((w, i) => {
        const shown = !hidden.has(i);
        box.append(h('button', {
          class: 'cal-day-tg' + (shown ? ' on' : ''),
          'aria-pressed': shown ? 'true' : 'false',
          'aria-label': cap(WEEK_LONG[i]) + (shown ? ': se ve' : ': oculto'),
          onclick: async () => {
            const next = new Set(hidden);
            if (shown) next.add(i); else next.delete(i);
            if (next.size >= 7) { toast('Deja al menos un día'); return; }
            await setPrefs({ calHiddenDays: [...next].sort((a, b) => a - b) });
            draw();
          },
        }, h('span', { class: 'cal-day-tg-l' }, w), h('span', { class: 'cal-day-tg-s' }, shown ? 'se ve' : 'oculto')));
      });
      el.append(box);
    };
    await draw();
  },
});

const WEEK_LONG = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];

registerSettingsSection({
  id: 'tiempo', title: 'Tiempo (lluvia)', order: 75,
  async render(el) {
    let results = null; let searchMsg = '';
    const input = h('input', { class: 'input', type: 'search', placeholder: 'Buscar ciudad', enterkeyhint: 'search', autocomplete: 'off' });

    const addCity = async (c) => {
      const prefs = await getPrefs();
      const list = Array.isArray(prefs.weatherCities) ? prefs.weatherCities : [];
      const id = cityId(c);
      const city = { name: c.name, lat: c.lat, lon: c.lon, region: c.region || '', country: c.country || '' };
      const next = list.some((x) => cityId(x) === id) ? list : [...list, city];
      // La que añado pasa a ser la activa.
      await setPrefs({ weatherCities: next, weatherCityId: id });
      results = null; searchMsg = ''; input.value = '';
      draw();
    };

    const doSearch = async () => {
      const q = input.value.trim();
      if (!q) return;
      searchMsg = 'Buscando…'; results = null; draw();
      try {
        results = await searchCities(q);
        searchMsg = results.length ? '' : 'No encuentro "' + q + '".';
      } catch (e) {
        results = null; searchMsg = 'No se pudo buscar. ¿Tienes conexión?';
      }
      draw();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });

    const draw = async () => {
      const prefs = await getPrefs();
      const list = Array.isArray(prefs.weatherCities) ? prefs.weatherCities : [];
      const active = activeCity(prefs);
      clear(el);
      el.append(h('p', { class: 'muted small' },
        'Pone el tiempo previsto (sol, nubes, niebla, lluvia, tormenta, nieve) en hoy y los próximos días del calendario. Para eso se manda a Open-Meteo solo el nombre de la ciudad y sus coordenadas, nada más. Sin ciudades, no se consulta nada.'));

      if (list.length) {
        el.append(h('div', { class: 'field-label' }, 'Ciudad de la previsión'));
        const box = h('div', { class: 'wx-cities', role: 'radiogroup' });
        for (const c of list) {
          const id = cityId(c);
          const on = active && cityId(active) === id;
          box.append(h('div', { class: 'wx-city' },
            h('button', {
              class: 'wx-city-pick' + (on ? ' on' : ''), role: 'radio', 'aria-checked': on ? 'true' : 'false',
              onclick: async () => { await setPrefs({ weatherCityId: id }); draw(); },
            }, h('span', { class: 'wx-city-dot', 'aria-hidden': 'true' }), h('span', { class: 'wx-city-name' }, c.name,
              c.region || c.country ? h('span', { class: 'muted small' }, ' · ' + [c.region, c.country].filter(Boolean).join(', ')) : null)),
            h('button', {
              class: 'btn btn-sm wx-city-del', 'aria-label': 'Quitar ' + c.name,
              onclick: async () => {
                const next = list.filter((x) => cityId(x) !== id);
                const curId = active ? cityId(active) : null;
                await setPrefs({ weatherCities: next, weatherCityId: curId === id ? (next[0] ? cityId(next[0]) : null) : curId });
                draw();
              },
            }, 'Quitar')));
        }
        el.append(box);
      } else {
        el.append(h('p', { class: 'empty' }, 'Sin ciudades: el calendario no enseña el tiempo.'));
      }

      const quick = QUICK_CITIES.filter((q) => !list.some((x) => cityId(x) === cityId(q)));
      if (quick.length) {
        el.append(h('div', { class: 'wx-quick' }, quick.map((q) => h('button', { class: 'btn', onclick: () => addCity(q) }, '+ ' + q.name))));
      }

      el.append(h('div', { class: 'wx-search' }, input, h('button', { class: 'btn', onclick: doSearch }, 'Buscar')));
      if (searchMsg) el.append(h('p', { class: 'small muted' }, searchMsg));
      if (results && results.length) {
        el.append(h('div', { class: 'wx-results' }, results.map((r) => h('button', { class: 'btn wx-result', onclick: () => addCity(r) }, '+ ' + cityLabel(r)))));
      }
    };
    await draw();
  },
});

// Al abrir la app: previsión por detrás, sin esperar (no frena el arranque). En node (pruebas) no hay IndexedDB.
if (typeof indexedDB !== 'undefined' && typeof window !== 'undefined' && window.setTimeout) {
  window.setTimeout(() => { refreshWeather(); }, 1500);
  window.addEventListener('online', () => refreshWeather());
}
