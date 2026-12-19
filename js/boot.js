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
  // se pide la versión nueva y se recarga una sola vez.
  window.addEventListener('error', function (e) {
    var msg = String((e && e.message) || '');
    if (!/SyntaxError|import|export|module/i.test(msg)) return;
    if (sessionStorage.getItem('calle-boot-retry')) return;
    sessionStorage.setItem('calle-boot-retry', '1');
    regP.then(function (reg) { return reg.update(); }).catch(function () {}).then(function () {
      setTimeout(function () { location.reload(); }, 1500);
    });
  });
  window.addEventListener('load', function () {
    setTimeout(function () { sessionStorage.removeItem('calle-boot-retry'); }, 15000);
  });
})();
