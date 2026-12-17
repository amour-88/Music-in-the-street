// Pestaña Pases: todo lo tocado por día (el más reciente arriba), numerado 1, 2, 3… por día y editable.
import { passesBetween, sessionsBetween, byIndex, getAll } from './db.js';
import { on } from './bus.js';
import { people, dayKey, dayRange, placePath, ORIGIN_LABEL } from './model.js';
import { h, clear, plural, fmtDay, fmtClock, fmtDur, DAYS_LONG } from './ui.js';
import { openPassEditor, openSessionEditor } from './editors.js';

const STEP_DAYS = 30;
let days = STEP_DAYS;
let root = null;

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
        h('div', { class: 'pday-sum num' }, plural(list.length, 'pase') + ' · ' + plural(pp, 'persona') + ' · ' + coins + ' 🪙 · ' + bills + ' 💵')));
    let n = 0;
    let lastSess;
    for (const p of list) {
      n++;
      if (p.sessionId !== lastSess) {
        lastSess = p.sessionId;
        const s = sessById.get(p.sessionId);
        if (s) {
          const sp = list.filter((x) => x.sessionId === s.id);
          day.append(h('button', { class: 'psess', onclick: () => openSessionEditor(s.id) },
            h('span', {}, cap(s.slot) + ' · ' + fmtClock(s.startedAt) + '–' + (s.endedAt ? fmtClock(s.endedAt) : 'en marcha') +
              (s.endedAt ? ' · ' + fmtDur(s.endedAt - s.startedAt) : '')),
            h('span', { class: 'muted' }, (s.placeId && places.get(s.placeId) ? placePath(s.placeId, places) + ' · ' : '') +
              sp.reduce((a, x) => a + people(x), 0) + ' pers. ✎')));
        }
      }
      const place = p.placeId && places.get(p.placeId) ? places.get(p.placeId).name : '';
      day.append(h('button', { class: 'prow', onclick: () => openPassEditor(p.id) },
        h('span', { class: 'prow-n num' }, String(n)),
        h('span', { class: 'prow-main' },
          h('span', { class: 'prow-song' }, p.songName),
          h('span', { class: 'prow-sub muted' }, fmtClock(p.startedAt) + '–' + fmtClock(p.endedAt) +
            (p.origin && p.origin !== 'manual' ? ' · ' + ORIGIN_LABEL[p.origin] : '') + (place ? ' · ' + place : '') +
            (p.note ? ' · 📝' : ''))),
        h('span', { class: 'prow-count' },
          h('span', { class: 'prow-people num' }, String(people(p))),
          h('span', { class: 'prow-cb num muted' }, p.coins + '🪙 ' + p.bills + '💵'))));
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
