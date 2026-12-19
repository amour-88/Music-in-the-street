// Pestaña Pases: todo lo tocado por día (el más reciente arriba), numerado 1, 2, 3… por día y editable.
// Dentro del día, cada sesión es un desplegable (toca la cabecera para plegarla) y lo último tocado va arriba.
import { passesBetween, sessionsBetween, byIndex, getAll } from './db.js';
import { on } from './bus.js';
import { people, dayKey, dayRange, placePath, ORIGIN_LABEL } from './model.js';
import { h, clear, plural, fmtDay, fmtClock, fmtDur, DAYS_LONG } from './ui.js';
import { openPassEditor, openSessionEditor } from './editors.js';
import { cbNodes } from './icons.js';

const STEP_DAYS = 30;
let days = STEP_DAYS;
let root = null;

// Sesiones plegadas (día|sesión). Se recuerda en el móvil; es solo cómo se ve, no son datos.
const COLLAPSED_KEY = 'calle-pases-plegadas';
const collapsed = new Set((() => { try { return JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]'); } catch (e) { return []; } })());
function saveCollapsed() {
  try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed].slice(-200))); } catch (e) { /* nada */ }
}

function startOfDaysAgo(n) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (n - 1));
  return d.getTime();
}

async function render() {
  if (!root) return;
  const from = startOfDaysAgo(days);
  const to = Date.now() + 86400000;
  const [passes, sessions, placesArr, older] = await Promise.all([
    passesBetween(from, to),
    sessionsBetween(from - 86400000, to),
    getAll('places'),
    byIndex('passes', 'startedAt', undefined, from - 1),
  ]);
  const places = new Map(placesArr.map((p) => [p.id, p]));
  const sessById = new Map(sessions.map((s) => [s.id, s]));

  // Agrupa por día.
  const byDay = new Map();
  for (const p of passes) {
    const k = dayKey(p.startedAt);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(p);
  }
  const keys = [...byDay.keys()].sort().reverse();

  const frag = h('div', { class: 'passes-view' });
  if (!keys.length) {
    frag.append(h('p', { class: 'empty' }, older.length ? 'No has tocado en los últimos ' + days + ' días.' : 'Aún no has tocado. Los pases aparecerán aquí.'));
  }
  for (const k of keys) {
    const list = byDay.get(k).sort((a, b) => a.startedAt - b.startedAt);
    const [ds] = dayRange(k);
    const pp = list.reduce((a, p) => a + people(p), 0);
    const coins = list.reduce((a, p) => a + (p.coins || 0), 0);
    const bills = list.reduce((a, p) => a + (p.bills || 0), 0);
    const day = h('section', { class: 'pday' },
      h('header', { class: 'pday-head' },
        h('div', { class: 'pday-title' }, cap(fmtDay(ds)), h('span', { class: 'muted pday-wd' }, fmtDay(ds) === 'hoy' || fmtDay(ds) === 'ayer' ? ' · ' + DAYS_LONG[new Date(ds).getDay()] : '')),
        h('div', { class: 'pday-sum num' }, plural(list.length, 'pase') + ' · ' + plural(pp, 'persona') + ' · ', cbNodes(coins, bills))));
    // Número de cada pase en el día (1, 2, 3… por orden de hora), aunque se enseñen al revés.
    const num = new Map(list.map((p, i) => [p.id, i + 1]));
    // Grupos por sesión: la más reciente arriba y, dentro, lo último tocado arriba.
    const groups = new Map();
    for (const p of list) {
      const g = sessById.has(p.sessionId) ? p.sessionId : 'none';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(p);
    }
    const order = [...groups.entries()].sort((a, b) => b[1][b[1].length - 1].startedAt - a[1][a[1].length - 1].startedAt);
    for (const [gid, gp] of order) {
      const s = sessById.get(gid);
      const key = k + '|' + gid;
      const isOpen = !collapsed.has(key);
      const gPeople = gp.reduce((a, x) => a + people(x), 0);
      const gCoins = gp.reduce((a, x) => a + (x.coins || 0), 0);
      const gBills = gp.reduce((a, x) => a + (x.bills || 0), 0);
      const title = s
        ? cap(s.slot) + ' · ' + fmtClock(s.startedAt) + '–' + (s.endedAt ? fmtClock(s.endedAt) : 'en marcha') + (s.endedAt ? ' · ' + fmtDur(s.endedAt - s.startedAt) : '')
        : 'Sin sesión';
      const sub = (s && s.placeId && places.get(s.placeId) ? placePath(s.placeId, places) + ' · ' : '') +
        plural(gp.length, 'pase') + ' · ' + plural(gPeople, 'persona') + ' · ';
      const body = h('div', { class: 'psess-body', hidden: !isOpen });
      const toggle = h('button', {
        class: 'psess-toggle', 'aria-expanded': String(isOpen),
        'aria-label': (isOpen ? 'Plegar ' : 'Desplegar ') + title,
        onclick: () => {
          const open = body.hidden;
          body.hidden = !open;
          if (open) collapsed.delete(key); else collapsed.add(key);
          saveCollapsed();
          toggle.setAttribute('aria-expanded', String(open));
          toggle.setAttribute('aria-label', (open ? 'Plegar ' : 'Desplegar ') + title);
          head.classList.toggle('closed', !open);
        },
      },
      h('span', { class: 'psess-chev', 'aria-hidden': 'true' }, '▾'),
      h('span', { class: 'psess-txt' }, h('span', { class: 'psess-title' }, title), h('span', { class: 'muted psess-sub' }, sub, cbNodes(gCoins, gBills))));
      const head = h('div', { class: 'psess' + (isOpen ? '' : ' closed') }, toggle,
        s ? h('button', { class: 'psess-edit', 'aria-label': 'Editar la sesión', onclick: () => openSessionEditor(s.id) }, '✎') : null);
      for (const p of [...gp].reverse()) {
        const place = p.placeId && places.get(p.placeId) ? places.get(p.placeId).name : '';
        body.append(h('button', { class: 'prow', onclick: () => openPassEditor(p.id) },
          h('span', { class: 'prow-n num' }, String(num.get(p.id))),
          h('span', { class: 'prow-main' },
            h('span', { class: 'prow-song' }, p.songName),
            h('span', { class: 'prow-sub muted' }, fmtClock(p.startedAt) + '–' + fmtClock(p.endedAt) +
              (p.origin && p.origin !== 'manual' ? ' · ' + ORIGIN_LABEL[p.origin] : '') + (place ? ' · ' + place : '') +
              (p.note ? ' · 📝' : ''))),
          h('span', { class: 'prow-count' },
            h('span', { class: 'prow-people num' }, String(people(p))),
            h('span', { class: 'prow-cb num muted' }, cbNodes(p.coins, p.bills, ' ')))));
      }
      day.append(h('div', { class: 'psess-group' }, head, body));
    }
    frag.append(day);
  }
  if (older.length) {
    frag.append(h('button', { class: 'btn btn-block passes-more', onclick: () => { days += STEP_DAYS; render(); } }, 'Ver más (' + STEP_DAYS + ' días antes)'));
  }
  clear(root).append(frag);
}

function cap(s) { return s ? s[0].toUpperCase() + s.slice(1) : s; }

let timer = null;
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(render, 60);
}

export async function mountPasses(el) {
  root = el;
  await render();
  on('change', (c) => {
    if (['passes', 'sessions', 'places', 'songs'].includes(c.store)) schedule();
  });
  on('tab', (t) => { if (t === 'pases') schedule(); });
}
