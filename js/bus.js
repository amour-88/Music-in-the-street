// Bus de eventos mínimo compartido por toda la app.
// Eventos usados:
//   'change'  {store, id, op}  -> cualquier escritura en IndexedDB (db.js)
//   'prefs'   prefs            -> cambian los ajustes
//   'tab'     name             -> se muestra una pestaña ('tocar'|'pases'|'caja'|'datos')
//   'active-pass' pass|null    -> empieza/termina/cambia el pase en marcha (play.js)
const target = new EventTarget();

export function on(type, fn) {
  const handler = (e) => fn(e.detail);
  target.addEventListener(type, handler);
  return () => target.removeEventListener(type, handler);
}

export function emit(type, detail) {
  target.dispatchEvent(new CustomEvent(type, { detail }));
}

// Llama a fn como mucho una vez por frame aunque se pida muchas veces.
export function debounceFrame(fn) {
  let pending = false;
  return (...args) => {
    if (pending) return;
    pending = true;
    const run = () => { pending = false; fn(...args); };
    // En segundo plano requestAnimationFrame no corre: ahí, setTimeout.
    const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
    if (visible && typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
  };
}
