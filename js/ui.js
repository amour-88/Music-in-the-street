// Utilidades de interfaz compartidas: DOM, formatos, hojas, avisos, vibración.

// ---------- DOM ----------

// h('button', {class:'btn', onclick: fn}, 'Texto', otroNodo)
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'value' || k === 'checked' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- Formatos (español de España) ----------

const pad2 = (n) => String(n).padStart(2, '0');

export function fmtClock(ts) {
  if (!ts) return '--:--';
  const d = new Date(ts);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

// 198 -> '3:18'
export function fmtMMSS(sec) {
  sec = Math.max(0, Math.round(sec));
  return Math.floor(sec / 60) + ':' + pad2(sec % 60);
}

// '3:18' -> 198 ; '198' -> 198 ; inválido -> null
export function parseMMSS(str) {
  const s = String(str || '').trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = s.match(/^(\d+)[:.,'](\d{1,2})$/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

// Cronómetro: '1:05:23' o '5:23'
export function fmtHMS(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const hh = Math.floor(t / 3600); const mm = Math.floor((t % 3600) / 60); const ss = t % 60;
  return hh ? hh + ':' + pad2(mm) + ':' + pad2(ss) : mm + ':' + pad2(ss);
}

// Duración legible: '1 h 05 min', '25 min'
export function fmtDur(ms) {
  const mins = Math.round(Math.max(0, ms) / 60000);
  const hh = Math.floor(mins / 60); const mm = mins % 60;
  if (!hh) return mm + ' min';
  return hh + ' h ' + pad2(mm) + ' min';
}

// '1 pase', '3 pases'. pl por defecto: sing + 's'.
export function plural(n, sing, pl = sing + 's') {
  return n + ' ' + (n === 1 ? sing : pl);
}

// Horas con decimales: 1,5 h
export function fmtHours(ms) {
  return fmtNum(ms / 3600000, 1) + ' h';
}

export function fmtNum(n, decimals = 0) {
  if (n == null || !isFinite(n)) return '–';
  return n.toLocaleString('es-ES', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

// 4830 -> '48,30 €'
export function fmtEuro(cents, { symbol = true } = {}) {
  if (cents == null || !isFinite(cents)) return '–';
  const s = (cents / 100).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true });
  return symbol ? s + ' €' : s;
}

const DAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const DAYS_LONG = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MONTHS_LONG = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export { DAYS, DAYS_LONG, MONTHS, MONTHS_LONG };

// 'mié 17 dic'  (con año si no es el actual)
export function fmtDate(ts) {
  const d = new Date(ts);
  let s = DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()];
  if (d.getFullYear() !== new Date().getFullYear()) s += ' ' + d.getFullYear();
  return s;
}

// 'hoy', 'ayer' o fmtDate
export function fmtDay(ts) {
  const d = new Date(ts); const t = new Date();
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (same(d, t)) return 'hoy';
  const y = new Date(t); y.setDate(t.getDate() - 1);
  if (same(d, y)) return 'ayer';
  return fmtDate(ts);
}

// 'hace 25 min', 'hace 1 h 10 min', 'ahora'
export function fmtAgo(ts, now = Date.now()) {
  const mins = Math.floor((now - ts) / 60000);
  if (mins < 1) return 'ahora';
  if (mins < 60) return 'hace ' + mins + ' min';
  const hh = Math.floor(mins / 60); const mm = mins % 60;
  return 'hace ' + hh + ' h' + (mm ? ' ' + mm + ' min' : '');
}

// valor para <input type="date"> y <input type="time">
export function toDateInput(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
export function toTimeInput(ts) {
  const d = new Date(ts);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
// '2026-12-17', '12:30' -> ms
export function fromDateTimeInputs(dateStr, timeStr = '00:00') {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = (timeStr || '00:00').split(':').map(Number);
  return new Date(y, m - 1, d, hh || 0, mm || 0).getTime();
}

// ---------- Vibración ----------

export const HAPTIC = {
  coin: 35,
  bill: [60, 60, 60],
  undo: [15, 40, 15],
  start: 80,
  end: [120, 80, 120],
  error: [200],
};

export function haptic(pattern) {
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) { /* nada */ }
}

// Reinicia una animación CSS en un elemento (para que se note cada toque).
export function bump(el, cls = 'bump') {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

// ---------- Avisos ----------

export function toast(msg, { action, onAction, ms = 2600 } = {}) {
  const root = document.getElementById('toast-root');
  const el = h('div', { class: 'toast', role: 'status' }, h('span', {}, msg));
  if (action) {
    el.append(h('button', { class: 'toast-action', onclick: () => { onAction?.(); el.remove(); } }, action));
    ms = Math.max(ms, 5000);
  }
  root.append(el);
  setTimeout(() => el.classList.add('out'), ms);
  setTimeout(() => el.remove(), ms + 400);
}

// ---------- Hojas (paneles que suben desde abajo) ----------
// El botón Atrás de Android cierra la hoja de arriba.

const sheetStack = [];
let ignorePop = 0;

window.addEventListener('popstate', () => {
  if (ignorePop > 0) { ignorePop--; return; }
  const top = sheetStack[sheetStack.length - 1];
  if (top) top._close(true);
});

// openSheet({title, body: Node|fn(sheet)->Node, actions:[Node], onClose, full})
// Devuelve {el, body, close}
export function openSheet({ title = '', body, actions, onClose, full = false } = {}) {
  const backdrop = h('div', { class: 'sheet-backdrop' });
  const content = h('div', { class: 'sheet-body' });
  const head = h('div', { class: 'sheet-head' },
    h('h2', { class: 'sheet-title' }, title),
    h('button', { class: 'icon-btn sheet-close', 'aria-label': 'Cerrar', onclick: () => sheet.close() }, '✕'));
  const foot = actions && actions.length ? h('div', { class: 'sheet-foot' }, actions) : null;
  const panel = h('div', { class: 'sheet' + (full ? ' sheet-full' : ''), role: 'dialog', 'aria-modal': 'true' }, head, content, foot);
  const wrap = h('div', { class: 'sheet-wrap' }, backdrop, panel);
  let closed = false;
  const sheet = {
    el: panel, body: content, head, foot,
    setTitle(t) { head.querySelector('.sheet-title').textContent = t; },
    _close(fromPop) {
      if (closed) return;
      closed = true;
      const i = sheetStack.indexOf(sheet);
      if (i >= 0) sheetStack.splice(i, 1);
      if (!fromPop) { ignorePop++; history.back(); }
      wrap.classList.add('out');
      setTimeout(() => wrap.remove(), 220);
      onClose?.();
    },
    close() { sheet._close(false); },
  };
  backdrop.addEventListener('click', () => sheet.close());
  const b = typeof body === 'function' ? body(sheet) : body;
  if (b) content.append(b);
  document.body.append(wrap);
  requestAnimationFrame(() => wrap.classList.add('in'));
  sheetStack.push(sheet);
  history.pushState({ sheet: sheetStack.length }, '');
  return sheet;
}

export function confirmDialog(text, { okText = 'Sí', cancelText = 'Cancelar', danger = false, title = '' } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const s = openSheet({
      title,
      body: h('p', { class: 'confirm-text' }, text),
      actions: [
        h('button', { class: 'btn', onclick: () => { answered = true; s.close(); resolve(false); } }, cancelText),
        h('button', { class: 'btn ' + (danger ? 'btn-danger' : 'btn-primary'), onclick: () => { answered = true; s.close(); resolve(true); } }, okText),
      ],
      onClose: () => { if (!answered) resolve(false); },
    });
  });
}

// Pide un texto. Devuelve string o null si se cancela.
export function promptText(title, { value = '', placeholder = '', okText = 'Guardar', multiline = false } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const input = multiline
      ? h('textarea', { class: 'input', rows: 4, placeholder, value })
      : h('input', { class: 'input', type: 'text', placeholder, value });
    const ok = () => { answered = true; s.close(); resolve(input.value.trim()); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !multiline) ok(); });
    const s = openSheet({
      title,
      body: input,
      actions: [
        h('button', { class: 'btn', onclick: () => { answered = true; s.close(); resolve(null); } }, 'Cancelar'),
        h('button', { class: 'btn btn-primary', onclick: ok }, okText),
      ],
      onClose: () => { if (!answered) resolve(null); },
    });
    setTimeout(() => input.focus(), 250);
  });
}

// Fila − [número] +   (valor entero >= min). onChange(nuevoValor)
export function stepper(value, onChange, { min = 0, label = '' } = {}) {
  let v = Math.floor(Number(value)) || 0; // por si llega como texto: "3" + 1 daría "31"
  const input = h('input', { class: 'stepper-input', type: 'number', inputmode: 'numeric', min, value: String(v), 'aria-label': label });
  const set = (n) => {
    n = Math.max(min, Math.floor(Number(n) || 0));
    v = n; input.value = String(n);
    onChange(n);
  };
  input.addEventListener('change', () => set(input.value));
  input.addEventListener('focus', () => input.select());
  const minus = h('button', { class: 'stepper-btn', 'aria-label': 'Menos ' + label, onclick: () => { haptic(15); set(v - 1); } }, '−');
  const plus = h('button', { class: 'stepper-btn', 'aria-label': 'Más ' + label, onclick: () => { haptic(15); set(v + 1); } }, '+');
  const el = h('div', { class: 'stepper' }, minus, input, plus);
  el.setValue = (n) => { v = n; input.value = String(n); };
  return el;
}

// Interruptor accesible. onChange(bool)
export function toggle(checked, onChange, label = '') {
  const input = h('input', { type: 'checkbox', class: 'toggle-input', checked: !!checked });
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'toggle' }, h('span', { class: 'toggle-label' }, label), input, h('span', { class: 'toggle-track' }));
}

// Control segmentado. options [{value,label}]
export function segmented(options, value, onChange) {
  const el = h('div', { class: 'segmented', role: 'group' });
  for (const o of options) {
    el.append(h('button', {
      class: 'seg' + (o.value === value ? ' on' : ''),
      'aria-pressed': o.value === value ? 'true' : 'false',
      onclick: () => {
        el.querySelectorAll('.seg').forEach((b) => { b.classList.remove('on'); b.setAttribute('aria-pressed', 'false'); });
        const btn = [...el.children][options.indexOf(o)];
        btn.classList.add('on'); btn.setAttribute('aria-pressed', 'true');
        onChange(o.value);
      },
    }, o.label));
  }
  return el;
}

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === 'light' ? '#ffffff' : '#000000';
  const btn = document.getElementById('btn-theme');
  if (btn) {
    btn.textContent = theme === 'light' ? '🌙' : '☀';
    btn.setAttribute('aria-label', theme === 'light' ? 'Cambiar a modo oscuro' : 'Cambiar a modo sol');
  }
}

// Descarga un Blob como archivo.
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
