// Pestaña Datos: estadísticas (presentación de stats.js), exportar a Excel, copia de seguridad y almacenamiento.
import { h, clear, fmtEuro, fmtNum, fmtDur, fmtDate, fmtClock, segmented, toast, fmtMMSS } from './ui.js';
import { on, debounceFrame } from './bus.js';
import { getPrefs, requestPersist } from './db.js';
import { computeStats, filterData, periodRange, FEW } from './stats.js';
import { loadAll, exportExcel, exportBackup, importBackupFile, shareExcel, shareBackup } from './export.js';

const PERIODS = [
  { value: 'mes', label: 'Este mes' },
  { value: 'mes-pasado', label: 'Mes pasado' },
  { value: '30', label: 'Últimos 30 días' },
  { value: 'año', label: 'Este año' },
  { value: 'todo', label: 'Todo' },
  { value: 'custom', label: 'Personalizado' },
];

const SECTIONS = [
  { id: 'resumen', title: 'Resumen', open: true },
  { id: 'canciones', title: 'Canciones' },
  { id: 'cuando', title: 'Día, franja y hora' },
  { id: 'sitios', title: 'Sitios' },
  { id: 'sesiones', title: 'Sesiones' },
  { id: 'etiquetas', title: 'Etiquetas de las notas' },
  { id: 'orden', title: 'Orden y origen' },
  { id: 'totales', title: 'Semanas y meses' },
  { id: 'exportar', title: 'Exportar y copia de seguridad', open: true },
];

// Resumen y Exportar van siempre a su aire; del resto solo puede haber uno abierto a la vez:
// al abrir uno se cierra el que estuviera abierto, para no tener que ir plegando a mano.
const SOLO = new Set(['canciones', 'cuando', 'sitios', 'sesiones', 'etiquetas', 'orden', 'totales']);
const dets = {};

const state = {
  period: 'mes',
  custom: { from: null, to: null },
  sorts: {},
  open: Object.fromEntries(SECTIONS.map((s) => [s.id, !!s.open])),
  when: 'weekday',
  level: 1,
  totals: 'week',
};

let root = null;
let content = null;
let stats = null;
let range = { from: null, to: null };
let dirty = false;
let renderToken = 0;
const bodies = {};

// ---------- Formatos ----------

const dash = '–';
const f2 = (v) => (v == null ? dash : fmtNum(v, 2));
const f1 = (v) => (v == null ? dash : fmtNum(v, 1));
const fE = (cents) => (cents == null ? dash : fmtEuro(Math.round(cents)));
const fEh = (cph) => (cph == null ? dash : fmtEuro(Math.round(cph)));
const fPct = (x) => (x == null ? dash : fmtNum(x * 100, 0) + ' %');

function fmtRange(r) {
  const k2d = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
  if (!r.from && !r.to) return 'Todos los datos';
  if (r.from && r.to) return fmtDate(k2d(r.from)) + ' – ' + fmtDate(k2d(r.to));
  return r.from ? 'Desde ' + fmtDate(k2d(r.from)) : 'Hasta ' + fmtDate(k2d(r.to));
}

// ---------- Tabla ordenable con barras ----------
// cols: [{key, label, fmt(row), sort(row)?, text?:true}]  rows: [{…, children?:[…]}]
// opts: {id, defaultSort:{key, dir}, barKey, nKey}
function statTable(rows, cols, opts) {
  const wrap = h('div', { class: 'dt-wrap' });
  const draw = () => {
    clear(wrap);
    if (!rows.length) { wrap.append(h('p', { class: 'empty' }, 'Sin datos en este periodo.')); return; }
    const sort = state.sorts[opts.id] || opts.defaultSort;
    const col = cols.find((c) => c.key === sort.key) || cols[0];
    const val = (r) => (col.sort ? col.sort(r) : r[col.key]);
    const sorted = [...rows].sort((a, b) => {
      const va = val(a); const vb = val(b);
      if (col.text) return String(va).localeCompare(String(vb), 'es') * (sort.dir === 'asc' ? 1 : -1);
      const na = va == null || Number.isNaN(va); const nb = vb == null || Number.isNaN(vb);
      if (na && nb) return 0;
      if (na) return 1;
      if (nb) return -1;
      return (va - vb) * (sort.dir === 'asc' ? 1 : -1);
    });
    const barKey = opts.barKey;
    const max = barKey ? Math.max(0, ...rows.map((r) => r[barKey] || 0), ...rows.flatMap((r) => (r.children || []).map((c) => c[barKey] || 0))) : 0;
    const nKey = opts.nKey || 'passes';

    const head = h('tr', {}, cols.map((c) => {
      const on = c.key === sort.key;
      return h('th', {
        class: (c.text ? 'dt-text' : 'dt-num') + (on ? ' on' : ''),
        scope: 'col',
        'aria-sort': on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : null,
      }, h('button', {
        class: 'dt-sort',
        onclick: () => {
          const cur = state.sorts[opts.id] || opts.defaultSort;
          state.sorts[opts.id] = cur.key === c.key
            ? { key: c.key, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
            : { key: c.key, dir: c.text ? 'asc' : 'desc' };
          draw();
        },
      }, c.label, on ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''));
    }));

    const rowEl = (r, sub = false) => {
      const few = r[nKey] != null && r[nKey] < FEW;
      return h('tr', { class: (sub ? 'dt-sub' : '') + (few ? ' dt-few' : ''), title: few ? 'Pocas muestras: poco fiable' : null },
        cols.map((c, i) => {
          if (i === 0) {
            const pct = barKey && max > 0 && r[barKey] > 0 ? Math.max(2, (r[barKey] / max) * 100) : 0;
            return h('th', { class: 'dt-label', scope: 'row' },
              h('span', { class: 'dt-name' }, sub ? '↳ ' : '', c.fmt ? c.fmt(r) : r[c.key]),
              barKey ? h('span', { class: 'dt-bar', 'aria-hidden': 'true' }, h('span', { style: { width: pct + '%' } })) : null);
          }
          return h('td', { class: c.text ? 'dt-text' : 'dt-num' }, c.fmt ? c.fmt(r) : r[c.key]);
        }));
    };
    const tbody = h('tbody', {});
    for (const r of sorted) {
      tbody.append(rowEl(r));
      for (const ch of r.children || []) tbody.append(rowEl(ch, true));
    }
    wrap.append(h('div', { class: 'dt-scroll' }, h('table', { class: 'dt' }, h('thead', {}, head), tbody)));
  };
  draw();
  return wrap;
}

const fewNote = () => h('p', { class: 'muted small dt-legend' }, `En gris: menos de ${FEW} pases, poco fiable. Toca una cabecera para ordenar.`);

// Columnas comunes de grupos (día, franja, hora, sitio)
function groupCols(firstLabel) {
  return [
    { key: 'label', label: firstLabel, text: true, sort: (r) => r.sortLabel ?? r.label },
    { key: 'ppp', label: 'Pers./pase', fmt: (r) => f2(r.ppp) },
    { key: 'pph', label: 'Pers./h', fmt: (r) => f1(r.pph) },
    { key: 'eph', label: '€/h', fmt: (r) => fEh(r.eph) },
    { key: 'bpp', label: 'Billetes/pase', fmt: (r) => f2(r.bpp) },
    { key: 'passes', label: 'Pases', fmt: (r) => fmtNum(r.passes) },
  ];
}

// ---------- Secciones ----------

function secResumen(s) {
  const t = s.totals;
  const tile = (label, value, key = false) => h('div', { class: 'stat-tile' + (key ? ' key' : '') },
    h('div', { class: 'stat-value num' }, value), h('div', { class: 'stat-label' }, label));
  return h('div', {},
    h('div', { class: 'stat-grid' },
      tile('personas por pase', f2(t.ppp), true),
      tile(t.people === 1 ? 'persona' : 'personas', fmtNum(t.people)),
      tile(t.passes === 1 ? 'pase' : 'pases', fmtNum(t.passes)),
      tile(t.sessions === 1 ? 'sesión' : 'sesiones', fmtNum(t.sessions)),
      tile('horas tocadas', f1(t.hours)),
      tile('personas por hora', f1(t.pph)),
      tile('ganado', fE(t.euros)),
      tile('€ por hora', fEh(t.eph)),
      tile('billetes por pase', f2(t.bpp)),
      tile('% billetes', fPct(t.billShare))),
    t.manualCounts ? h('p', { class: 'muted small' }, 'Incluye ' + (t.manualCounts === 1 ? '1 recuento' : t.manualCounts + ' recuentos') + ' de caja sin sesión registrada.') : null,
    h('p', { class: 'muted small' }, 'El €/h solo cuenta las sesiones con la caja contada.'));
}

function secCanciones(s) {
  const rows = s.songs.map((r) => ({
    ...r,
    children: r.versions.length > 1
      ? r.versions.map((v) => ({ ...v, label: v.label + (v.durationSec != null ? ' · ' + fmtMMSS(v.durationSec) : '') }))
      : [],
  }));
  return h('div', {},
    statTable(rows, [
      { key: 'label', label: 'Canción', text: true },
      { key: 'ppp', label: 'Pers./pase', fmt: (r) => f2(r.ppp) },
      { key: 'passes', label: 'Pases', fmt: (r) => fmtNum(r.passes) },
      { key: 'people', label: 'Total', fmt: (r) => fmtNum(r.people) },
      { key: 'bpp', label: 'Billetes/pase', fmt: (r) => f2(r.bpp) },
      { key: 'billShare', label: '% billetes', fmt: (r) => fPct(r.billShare) },
    ], { id: 'songs', defaultSort: { key: 'ppp', dir: 'desc' }, barKey: 'ppp' }),
    fewNote(),
    s.songs.some((r) => r.versions.length > 1) ? h('p', { class: 'muted small' }, '↳ Cada versión del acompañamiento, con su propia media.') : null);
}

function secCuando(s) {
  const body = h('div', {});
  const draw = () => {
    clear(body);
    const map = { weekday: ['Día', s.weekday], slot: ['Franja', s.slot], hour: ['Hora', s.hour] };
    const [label, rows] = map[state.when];
    const rr = rows.map((r) => ({ ...r, sortLabel: typeof r.key === 'number' ? String(r.key).padStart(2, '0') : r.label }));
    body.append(statTable(rr, groupCols(label), { id: 'when-' + state.when, defaultSort: { key: 'ppp', dir: 'desc' }, barKey: 'ppp' }));
    if (state.when === 'hour') body.append(h('p', { class: 'muted small' }, 'Por hora: los pases cuentan en la hora en que empiezan; el tiempo y el dinero de cada sesión se reparten entre las horas que dura.'));
  };
  draw();
  return h('div', {},
    segmented([{ value: 'weekday', label: 'Día' }, { value: 'slot', label: 'Franja' }, { value: 'hour', label: 'Hora' }],
      state.when, (v) => { state.when = v; draw(); }),
    body, fewNote());
}

function secSitios(s) {
  const body = h('div', {});
  const draw = () => {
    clear(body);
    const names = { 1: 'Ciudad', 2: 'Calle o zona', 3: 'Punto' };
    body.append(statTable(s.places[state.level], groupCols(names[state.level]),
      { id: 'place-' + state.level, defaultSort: { key: 'ppp', dir: 'desc' }, barKey: 'ppp' }));
  };
  draw();
  return h('div', {},
    segmented([{ value: 1, label: 'Ciudad' }, { value: 2, label: 'Calle' }, { value: 3, label: 'Punto' }],
      state.level, (v) => { state.level = v; draw(); }),
    body, fewNote(),
    h('p', { class: 'muted small' }, 'Si cambias de sitio a mitad de sesión, el tiempo y el dinero se reparten según los pases hechos en cada sitio.'));
}

function secSesiones(s) {
  return h('div', {},
    statTable(s.sessions, [
      {
        key: 'startedAt', label: 'Sesión', sort: (r) => r.startedAt,
        fmt: (r) => h('span', {}, fmtDate(r.startedAt) + ' · ' + r.slot,
          h('span', { class: 'dt-sub-line' }, fmtClock(r.startedAt) + '–' + (r.endedAt ? fmtClock(r.endedAt) : 'ahora') + (r.place ? ' · ' + r.place : ''))),
      },
      { key: 'ms', label: 'Duración', fmt: (r) => fmtDur(r.ms) },
      { key: 'people', label: 'Personas', fmt: (r) => fmtNum(r.people) },
      { key: 'ppp', label: 'Pers./pase', fmt: (r) => f2(r.ppp) },
      { key: 'euros', label: 'Euros', fmt: (r) => fE(r.euros) },
      { key: 'eph', label: '€/h', fmt: (r) => fEh(r.eph) },
    ], { id: 'sessions', defaultSort: { key: 'startedAt', dir: 'desc' }, barKey: 'ppp', nKey: 'passes' }),
    h('p', { class: 'muted small' }, 'Euros: el recuento de caja enlazado a la sesión.'));
}

function secEtiquetas(s) {
  if (!s.tags.length) return h('p', { class: 'empty' }, 'Todavía no hay notas con etiquetas en este periodo.');
  const two = (a, b, f) => h('span', { class: 'dt-two' }, h('span', { class: 'dt-with' }, f(a)), h('span', { class: 'dt-without' }, f(b)));
  const rows = s.tags.map((t) => ({ ...t, n: t.with.sessions, passes: t.with.passes, pppW: t.with.ppp, pphW: t.with.pph, ephW: t.with.eph }));
  return h('div', {},
    statTable(rows, [
      { key: 'label', label: 'Etiqueta', text: true, fmt: (r) => r.label + ' (' + r.n + ')' },
      { key: 'pppW', label: 'Pers./pase', fmt: (r) => two(r.with.ppp, r.without.ppp, f2) },
      { key: 'pphW', label: 'Pers./h', fmt: (r) => two(r.with.pph, r.without.pph, f1) },
      { key: 'ephW', label: '€/h', fmt: (r) => two(r.with.eph, r.without.eph, fEh) },
    ], { id: 'tags', defaultSort: { key: 'pppW', dir: 'desc' }, nKey: 'n' }),
    h('p', { class: 'muted small' }, 'Arriba, las sesiones con esa etiqueta (entre paréntesis, cuántas); debajo, en gris, las demás sesiones del periodo.'));
}

function secOrden(s) {
  const cols = (first) => [
    { key: 'label', label: first, text: true, sort: (r) => (typeof r.key === 'number' ? String(r.key).padStart(2, '0') : r.label) },
    { key: 'ppp', label: 'Pers./pase', fmt: (r) => f2(r.ppp) },
    { key: 'bpp', label: 'Billetes/pase', fmt: (r) => f2(r.bpp) },
    { key: 'passes', label: 'Pases', fmt: (r) => fmtNum(r.passes) },
  ];
  return h('div', {},
    h('h3', { class: 'dt-h3' }, 'Posición en la sesión'),
    statTable(s.position, cols('Posición'), { id: 'position', defaultSort: { key: 'label', dir: 'asc' }, barKey: 'ppp' }),
    h('h3', { class: 'dt-h3' }, 'Origen de la canción'),
    statTable(s.origin, cols('Origen'), { id: 'origin', defaultSort: { key: 'ppp', dir: 'desc' }, barKey: 'ppp' }),
    fewNote());
}

function secTotales(s) {
  const body = h('div', {});
  const draw = () => {
    clear(body);
    const rows = state.totals === 'week' ? s.week : s.month;
    body.append(statTable(rows, [
      { key: 'key', label: state.totals === 'week' ? 'Semana' : 'Mes', text: true, sort: (r) => r.key, fmt: (r) => r.label },
      { key: 'euros', label: 'Ganado', fmt: (r) => fE(r.euros) },
      { key: 'hours', label: 'Horas', fmt: (r) => f1(r.hours) },
      { key: 'eph', label: '€/h', fmt: (r) => fEh(r.eph) },
      { key: 'people', label: 'Personas', fmt: (r) => fmtNum(r.people) },
      { key: 'ppp', label: 'Pers./pase', fmt: (r) => f2(r.ppp) },
      { key: 'passes', label: 'Pases', fmt: (r) => fmtNum(r.passes) },
      { key: 'sessions', label: 'Sesiones', fmt: (r) => fmtNum(r.sessions) },
    ], { id: 'totals-' + state.totals, defaultSort: { key: 'key', dir: 'desc' }, barKey: 'euros', nKey: '_' }));
  };
  draw();
  return h('div', {},
    segmented([{ value: 'week', label: 'Semanas' }, { value: 'month', label: 'Meses' }], state.totals, (v) => { state.totals = v; draw(); }),
    body);
}

function secExportar() {
  const fileIn = h('input', { type: 'file', accept: 'application/json,.json', hidden: true });
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files?.[0];
    fileIn.value = '';
    if (f) await importBackupFile(f);
  });
  const busy = (btn, fn) => async () => {
    btn.disabled = true;
    try { await fn(); } catch (e) { toast('Error: ' + (e.message || e)); } finally { btn.disabled = false; }
  };
  const bClaude = h('button', { class: 'btn btn-primary btn-block' }, '✨ Preguntar a Claude');
  bClaude.onclick = busy(bClaude, () => shareExcel(range));
  const bRange = h('button', { class: 'btn btn-block' }, 'Excel del periodo elegido');
  bRange.onclick = busy(bRange, () => exportExcel(range));
  const bAll = h('button', { class: 'btn btn-block' }, 'Excel con todo');
  bAll.onclick = busy(bAll, () => exportExcel({}));
  const bShareBackup = h('button', { class: 'btn btn-block' }, 'Guardar copia en Drive u otro sitio');
  bShareBackup.onclick = busy(bShareBackup, () => shareBackup());
  const bBackup = h('button', { class: 'btn btn-block' }, 'Descargar copia de seguridad');
  bBackup.onclick = busy(bBackup, () => exportBackup());
  const bRestore = h('button', { class: 'btn btn-block btn-ghost', onclick: () => fileIn.click() }, 'Restaurar desde una copia…');

  const storage = h('div', { class: 'storage muted small' }, 'Comprobando el almacenamiento…');
  checkStorage(storage);

  return h('div', { class: 'stack' },
    h('p', { class: 'muted small' }, 'Periodo elegido: ' + fmtRange(range) + '. El Excel trae cuatro hojas: Pases, Sesiones, Notas y Caja.'),
    bClaude,
    h('p', { class: 'muted small' }, 'Abre el menú de compartir con el Excel del periodo: elige la app de Claude y pregúntale lo que quieras (dónde y cuándo te compensa tocar, qué canciones dan más…). También sirve para guardarlo en Drive o mandarlo por correo.'),
    bRange, bAll,
    h('h3', { class: 'dt-h3' }, 'Copia de seguridad'),
    h('p', { class: 'muted small' }, 'Un archivo con todo, fotos incluidas. Guárdalo fuera del móvil (Drive, correo…) de vez en cuando.'),
    bShareBackup, bBackup, bRestore, fileIn,
    h('h3', { class: 'dt-h3' }, 'Almacenamiento'),
    storage);
}

async function checkStorage(el) {
  const st = navigator.storage;
  if (!st || !st.persisted) { el.textContent = 'Este navegador no informa del almacenamiento.'; return; }
  let persisted = false;
  try { persisted = await st.persisted(); } catch (e) { /* nada */ }
  let used = '';
  try {
    if (st.estimate) {
      const est = await st.estimate();
      const mb = (b) => fmtNum(b / 1048576, 1) + ' MB';
      if (est.usage != null) used = 'Ocupa ' + mb(est.usage) + (est.quota ? ' de ' + mb(est.quota) + ' disponibles' : '') + '.';
    }
  } catch (e) { /* nada */ }
  clear(el);
  el.append(
    h('p', { class: 'storage-state ' + (persisted ? 'ok' : 'warn') },
      persisted ? '✓ Protegido: el móvil no borrará tus datos para hacer sitio.'
        : '⚠ Sin protección: si el móvil se queda sin espacio, podría borrar los datos. Haz copias.'),
    used ? h('p', {}, used) : null,
    persisted ? null : h('button', {
      class: 'btn btn-sm',
      onclick: async () => {
        const ok = await requestPersist();
        toast(ok ? 'Datos protegidos' : 'El navegador no lo ha permitido. Instala la app y vuelve a probar.');
        checkStorage(el);
      },
    }, 'Pedir protección'));
}

const BUILDERS = {
  resumen: secResumen, canciones: secCanciones, cuando: secCuando, sitios: secSitios, sesiones: secSesiones,
  etiquetas: secEtiquetas, orden: secOrden, totales: secTotales, exportar: secExportar,
};

// ---------- Dibujo ----------

function drawSections() {
  clear(content);
  if (stats && !stats.totals.passes && !stats.totals.sessions && !stats.totals.euros) {
    content.append(h('p', { class: 'empty' }, 'Aún no hay pases ni caja en este periodo.'));
  }
  for (const sec of SECTIONS) {
    if (sec.id !== 'exportar' && stats && !stats.totals.passes && !stats.totals.sessions && !stats.totals.euros) continue;
    const body = h('div', { class: 'datos-sec-body' });
    bodies[sec.id] = body;
    // Resumen y Exportar van siempre abiertos: su cabecera no los pliega.
    const fixed = !SOLO.has(sec.id);
    const det = h('details', { class: 'datos-sec' + (fixed ? ' fixed' : ''), open: fixed || state.open[sec.id] },
      h('summary', fixed ? { onclick: (e) => e.preventDefault(), tabindex: '-1' } : {}, sec.title), body);
    let built = false;
    const build = () => { if (built) return; built = true; body.append(BUILDERS[sec.id](stats)); };
    dets[sec.id] = det;
    det.addEventListener('toggle', () => {
      // Al crear una sección ya abierta el navegador también lanza 'toggle': sin cambio, nada
      // (si no, cada redibujo desplazaba la pantalla hasta la sección abierta).
      if (state.open[sec.id] === det.open) { if (det.open) build(); return; }
      state.open[sec.id] = det.open;
      if (!det.open) return;
      build();
      if (SOLO.has(sec.id)) {
        for (const id of SOLO) {
          if (id !== sec.id && dets[id] && dets[id].open) { dets[id].open = false; state.open[id] = false; }
        }
        // Que la sección abierta quede a la vista (al cerrarse la de arriba, todo sube).
        requestAnimationFrame(() => det.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
      }
    });
    if (det.open) build();
    content.append(det);
  }
}

async function render() {
  const token = ++renderToken;
  range = periodRange(state.period, Date.now(), state.custom);
  const [all, prefs] = await Promise.all([loadAll(), getPrefs()]);
  if (token !== renderToken) return;
  stats = computeStats({ ...filterData(all, range), prefs, now: Date.now() });
  const label = root.querySelector('.datos-range');
  if (label) label.textContent = fmtRange(range);
  drawSections();
}

function controls() {
  const sel = h('select', { class: 'input datos-period', 'aria-label': 'Periodo' },
    PERIODS.map((p) => h('option', { value: p.value, selected: p.value === state.period }, p.label)));
  const from = h('input', { class: 'input', type: 'date', value: state.custom.from || '', 'aria-label': 'Desde' });
  const to = h('input', { class: 'input', type: 'date', value: state.custom.to || '', 'aria-label': 'Hasta' });
  const custom = h('div', { class: 'datos-custom', hidden: state.period !== 'custom' },
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Desde'), from),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Hasta'), to));
  sel.addEventListener('change', () => { state.period = sel.value; custom.hidden = state.period !== 'custom'; render(); });
  const onDate = () => { state.custom = { from: from.value || null, to: to.value || null }; render(); };
  from.addEventListener('change', onDate);
  to.addEventListener('change', onDate);
  return h('div', { class: 'datos-controls' }, sel, custom, h('div', { class: 'datos-range muted small' }, ''));
}

export async function mountDatos(el) {
  root = el;
  clear(el);
  el.classList.add('datos');
  content = h('div', { class: 'datos-content' });
  el.append(controls(), content);
  await render();
  const req = debounceFrame(() => {
    if (el.hidden) { dirty = true; return; }
    render();
  });
  on('change', (c) => { if (c && c.store === 'kv') return; req(); });
  on('prefs', () => req());
  on('tab', (t) => { if (t === 'datos' && dirty) { dirty = false; render(); } });
}
