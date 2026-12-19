// Arranque mínimo, fuera de los módulos de la app (script clásico): registra el service worker y
// recarga cuando llega una versión nueva. Va aparte para que, si alguna vez se mezclan archivos
// viejos y nuevos y la app no llega a arrancar, la actualización siga funcionando y la arregle.
(function () {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  var sw = navigator.serviceWorker;
  var hadController = !!sw.controller;
  var reloaded = false;
  // Con una hoja abierta (contando la caja, editando un pase…) se espera a que se cierre: recargar
  // ahí perdería lo que se está escribiendo. El pase en marcha está guardado y vuelve igual.
  function reloadWhenIdle() {
    if (document.querySelector('.sheet-wrap')) { setTimeout(reloadWhenIdle, 1000); return; }
    location.reload();
  }
  sw.addEventListener('controllerchange', function () {
    if (!hadController || reloaded) return;
    reloaded = true;
    reloadWhenIdle();
  });
  var regP = sw.register('sw.js', { updateViaCache: 'none' }).then(function (reg) { reg.update(); return reg; });
  regP.catch(function () {});

  // Si la app no arranca por un error al cargar sus archivos (por ejemplo, versiones mezcladas),
  // se pide la versión nueva y se recarga una sola vez. Solo al arrancar (primeros 15 s) y con errores
  // de carga de módulos: un fallo cualquiera más tarde no recarga (perdería lo que se esté escribiendo).
  var booting = true;
  function retry(msg) {
    if (!booting || document.querySelector('.sheet-wrap')) return;
    if (!/SyntaxError|does not provide an export|import|module/i.test(String(msg || ''))) return;
    if (sessionStorage.getItem('calle-boot-retry')) return;
    sessionStorage.setItem('calle-boot-retry', '1');
    regP.then(function (reg) { return reg.update(); }).catch(function () {}).then(function () {
      setTimeout(function () { location.reload(); }, 1500);
    });
  }
  window.addEventListener('error', function (e) { retry(e && e.message); });
  // Un import() que falla (archivo que no llega) no lanza 'error' sino una promesa rechazada.
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    retry(r && (r.name === 'TypeError' || r.name === 'SyntaxError') ? r.message : '');
  });
  window.addEventListener('load', function () {
    // Se borra la marca pasado un rato: si vuelve a fallar en otro arranque, se reintenta otra vez
    // (una sola recarga por arranque, nunca en bucle: tras recargar, la marca sigue puesta 15 s).
    setTimeout(function () { booting = false; sessionStorage.removeItem('calle-boot-retry'); }, 15000);
  });
})();
