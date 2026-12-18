// Arranque: base de datos, pestañas, ajustes, pantalla encendida, modo sin conexión.
import { openDB, ensureSeed, getPrefs, setPrefs, requestPersist, getOpenSession } from './db.js';
import { on, emit } from './bus.js';
import { applyTheme, toast, fmtHMS } from './ui.js';
import { openSettings } from './settings.js';
import { mountTuner } from './tuner.js';
import { mountPlay } from './play.js';
import { mountPasses } from './passes.js';
import { mountCaja } from './caja.js';
import { mountDatos } from './datos.js';

const TITLES = { tocar: 'Tocar', pases: 'Pases', caja: 'Caja', datos: 'Datos' };
const mounted = {};

// El aviso de ResizeObserver es inofensivo (el navegador lo repite en el siguiente fotograma): no se enseña.
window.addEventListener('error', (e) => { if (/ResizeObserver loop/.test(e.message || '')) return; toast('Error: ' + (e.message || e)); });
window.addEventListener('unhandledrejection', (e) => toast('Error: ' + (e.reason?.message || e.reason)));

async function mount(tab) {
  if (mounted[tab]) return;
  mounted[tab] = true;
  if (tab === 'tocar') {
    await mountTuner(document.getElementById('tuner-slot'));
    await mountPlay(document.getElementById('play-slot'));
  } else if (tab === 'pases') await mountPasses(document.getElementById('view-pases'));
  else if (tab === 'caja') await mountCaja(document.getElementById('view-caja'));
  else if (tab === 'datos') await mountDatos(document.getElementById('view-datos'));
}

export async function showTab(tab) {
  if (!TITLES[tab]) tab = 'tocar';
  for (const v of document.querySelectorAll('.view')) v.hidden = v.dataset.tab !== tab;
  const tabs = [...document.querySelectorAll('.tab')];
  const i = tabs.findIndex((b) => b.dataset.tab === tab);
  if (i >= 0) document.getElementById('tabbar').style.setProperty('--i', String(i));
  for (const b of tabs) {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  document.getElementById('topbar-title').textContent = TITLES[tab];
  if (location.hash !== '#' + tab) history.replaceState(history.state, '', '#' + tab);
  await mount(tab);
  window.scrollTo(0, 0);
  emit('tab', tab);
}

// ---------- Pantalla siempre encendida mientras hay sesión ----------
let wakeLock = null;
let wakeBusy = null; // una petición a la vez: dos seguidas dejarían un bloqueo sin soltar
function refreshWakeLock() {
  if (!('wakeLock' in navigator)) return Promise.resolve();
  wakeBusy = (wakeBusy || Promise.resolve()).then(doRefreshWakeLock, doRefreshWakeLock);
  return wakeBusy;
}
async function doRefreshWakeLock() {
  try {
    const open = await getOpenSession();
    if (open && !wakeLock && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!open && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch (e) { wakeLock = null; }
}

// ---------- Cronómetro de sesión en la barra de arriba (siempre visible) ----------
let openStartedAt = null;
async function refreshTopClock() {
  try { openStartedAt = (await getOpenSession())?.startedAt ?? null; } catch (e) { openStartedAt = null; }
  paintTopClock();
}
function paintTopClock(now = Date.now()) {
  const el = document.getElementById('topbar-clock');
  if (!el) return;
  el.hidden = openStartedAt == null;
  if (openStartedAt != null) el.textContent = fmtHMS(now - openStartedAt);
}

async function init() {
  await openDB();
  await import('./auto.js'); // registra su sección de Ajustes antes de que se pueda abrir
  await ensureSeed();
  const prefs = await getPrefs();
  applyTheme(prefs.theme);

  document.getElementById('tabbar').addEventListener('click', (e) => {
    const b = e.target.closest('.tab');
    if (b) showTab(b.dataset.tab);
  });
  document.getElementById('btn-settings').addEventListener('click', () => openSettings());
  document.getElementById('btn-theme').addEventListener('click', async () => {
    const next = (await getPrefs()).theme === 'light' ? 'dark' : 'light';
    applyTheme(next);
    await setPrefs({ theme: next });
  });

  await showTab((location.hash || '#tocar').slice(1));

  on('change', (c) => { if (c.store === 'sessions') { refreshWakeLock(); refreshTopClock(); } });
  on('prefs', (p) => applyTheme(p.theme));
  refreshTopClock();
  // Un solo reloj para toda la app: los dos cronómetros (barra y Tocar) con el mismo instante.
  setInterval(() => { const now = Date.now(); paintTopClock(now); emit('tick', now); }, 250);
  document.addEventListener('visibilitychange', refreshWakeLock);
  refreshWakeLock();

  requestPersist();

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // Al llegar una versión nueva, la app se recarga sola una vez para enseñarla (el pase en marcha
    // se guarda en el móvil y vuelve igual tras recargar).
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      reloaded = true;
      location.reload();
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {});
  }
}

init();
