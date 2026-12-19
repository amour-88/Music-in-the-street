# Arquitectura de la app "Calle"

Nota técnica para quien programe la app (Claude). La especificación de qué hace la app está en "Especificación de la app.md", en la carpeta de arriba: esa nota manda.

## Principios

- Web app instalable (PWA): HTML, CSS y JavaScript con módulos ES, sin librerías externas ni paso de compilación.
	
- Todo en IndexedDB (base "calle"), sin servidor. Funciona sin conexión gracias a sw.js.
	
- Interfaz en español de España, de tú. Pensada para una mano: botones de 56 px como mínimo, alto contraste, modo oscuro (por defecto, fondo negro puro, botones en píldora, bordes casi invisibles) y modo sol (bordes marcados).
	
- El afinador va fijo en la mitad de abajo de Tocar (encima de las pestañas). tuner.js pone su altura en la variable CSS --tuner-h: main y el panel del pase (.dock) la suman para no quedar tapados. Con un pase en marcha el afinador se encoge (clase compact).
	
- Probar en local con el servidor "calle" de .claude/launch.json (python3 -m http.server 8765, sirve app/).

## Archivos

| Archivo | Bloque | Qué hace |
| --- | --- | --- |
| index.html | base | Estructura: barra de arriba, cuatro vistas, barra de pestañas |
| sw.js | base | Caché sin conexión (primero la caché, por detrás la red con no-cache; las navegaciones se piden por su dirección y una redirección no se guarda). Lista ASSETS: todo archivo nuevo va aquí. Subir VERSION en cada cambio |
| js/boot.js | base | Script clásico (no módulo) que index.html carga antes de app.js: registra sw.js, recarga al llegar una versión nueva (esperando a que no haya ninguna hoja abierta) y, si al arrancar falla la carga de un módulo, pide la versión nueva y recarga una sola vez (marca 'calle-boot-retry' en sessionStorage; solo los primeros 15 s) |
| js/app.js | base | Arranque, pestañas, pantalla encendida con sesión abierta, cronómetro de sesión y botón ☀/🌙 en la barra de arriba |
| js/bus.js | base | Eventos: on(tipo, fn), emit(tipo, dato) |
| js/db.js | base | IndexedDB, ajustes (getPrefs/setPrefs), datos iniciales, consultas comunes |
| js/model.js | base | Reglas puras: personas (num() pasa a número lo que llegue como texto), normalizeRecord (restoreBackup lo usa con cada registro de la copia), overnightEnd (editores: fin pasada la medianoche), franjas, totales de caja, sitios, numeración, horas tocadas (playedMs, manualMsOf) y medias por hora (rate, MIN_RATE_MS) |
| js/ui.js | base | h(), formatos, hojas, avisos, vibración, stepper, toggle, segmented |
| js/icons.js | base | Iconos propios de moneda y billete (mano que da, SVG de trazo con currentColor): moneyIcon(kind), cbNodes(coins, bills) para h() y cbText() para avisos. Clases .ico-money y .sr-only en base.css. Ya no se usan los emojis 🪙 💵 en pantalla |
| js/settings.js | base | Hoja de Ajustes; cada bloque registra su sección |
| css/base.css | base | Colores, botones, formularios, hojas |
| js/tuner.js, js/pitch.js, js/tuning.js, css/tuner.css | Afinador | Afinador cromático. tuning.js: estabilizador puro (mediana, confirmar notas nuevas con 3 lecturas, suavizado de la aguja, verde ±10 con margen hasta 12) y puerta de ruido adaptable |
| js/play.js, js/session.js, js/places.js, js/notes.js, js/editors.js, js/passes.js, js/repertoire.js, css/play.css | Tocar | Pases, sesiones, sitios, notas, editores, pestaña Pases, repertorio |
| js/caja.js, js/calendar.js, css/caja.css | Caja | Recuento, calendario (escala de grises heat-0..4 en caja.css, total por semana en ficha, días ocultos). calendar.cellAmount(cents) devuelve {euros, cents} (cents '' desde 999,50 €, que sale con k); weekAmount(cents) devuelve texto. Resumen del día. calendar.js registra en Ajustes "Calendario" (70) y "Tiempo (lluvia)" (75) |
| js/weather.js | Caja | Previsión de lluvia con Open-Meteo (sin clave). Lógica pura probada en test/weather.test.mjs; no importa ui.js |
| js/stats.js, js/auto.js, js/export.js, js/xlsx.js, js/datos.js, css/datos.css | Datos | Estadísticas, modo automático, Excel, copia de seguridad |
| test/*.mjs | todos | Pruebas con node |

## Modelo de datos (IndexedDB)

Fechas y horas siempre en milisegundos (Date.now()). Dinero siempre en céntimos enteros.

### songs

`{id, name, order, versions:[{id, name, durationSec}], activeVersionId, isOpener, isCloser, archived}`

- archived: canción quitada del repertorio sin perder sus pases.

### passes

`{id, sessionId, songId, songName, versionId, versionName, durationSec, marginSec, startedAt, endedAt, coins, bills, origin, position, prevSongId, prevSongName, placeId, note}`

- songName, versionName y durationSec son copias del momento de tocar: no cambian si luego edito la canción.
	
- origin: 'auto' (propuesta del modo automático), 'manual' (elegida por mí) o 'request' (petición).
	
- position: 1, 2, 3… dentro de la sesión. prevSongId/prevSongName: la canción tocada justo antes en la sesión (null si es la primera).
	
- personas = coins + bills (model.people). Los pases con 0 personas también se guardan.
	
- La numeración #1, #2… por día se calcula al mostrar (model.dayNumbers), no se guarda.
	
- Índices: sessionId, startedAt, songId.

### sessions

`{id, startedAt, endedAt, slot, placeId, autoOpened}`

- endedAt null = sesión en marcha (solo una abierta a la vez). slot: 'mañana' | 'tarde' | 'noche' (model.slotFor).
	
- placeId: sitio al empezar. Cada pase y cada nota guardan su propio placeId (cambio de sitio a mitad).
	
- Se cierra sola tras prefs.autoCloseMin (45) minutos sin pases: endedAt = fin del último pase.

### places

`{id, name, parentId, level, lat, lng, uses, lastUsedAt}`

- level 1 = ciudad (parentId null), 2 = calle o zona, 3 = punto exacto. Un pase puede apuntar a un sitio de nivel 2 o 3.

### notes

`{id, at, sessionId, placeId, text, tags:[]}`

### counts (caja)

`{id, date:'YYYY-MM-DD', sessionId, slot, manualHours, units:{5000:n, 2000:n, …, 1:n}, manualTotalCents, note, photo, createdAt}`

- units: unidades por billete o moneda, en céntimos (model.DENOMS). Total con model.countTotals.
	
- manualTotalCents: solo si se mete el total sin desglose (días pasados de las hojas).
	
- manualHours: horas tocadas cuando no hay sesión registrada.
	
- photo: Blob (imagen) o null.

### kv

`{key, value}`: 'prefs' (ajustes, ver DEFAULT_PREFS en db.js), 'seeded', 'activePass' (pase en marcha, para no perderlo si se cierra la app), 'currentPlaceId' (sitio elegido ahora), 'autoClosing' (id de la sesión en la que he pulsado "Ir al cierre" en modo automático).

- prefs.calHiddenDays: días ocultos del calendario, 0 = lunes … 6 = domingo (como las columnas de calendar.monthGrid). Nunca los 7. Su dinero sigue sumando en la semana y el mes; en la columna "Sem." un * avisa de que hay dinero de días ocultos. El total semanal solo cuenta los días de ese mes.
	
- prefs.weatherCities `[{name, lat, lon, region, country}]` y prefs.weatherCityId (weather.cityId(c) = 'lat,lon' con 3 decimales; si no casa, vale la primera). Vacío por defecto: sin ciudades no sale nada a internet.
	
- kv 'weather': `{fetchedAt, city:{name, lat, lon}, days:[{date, precip, prob, code}]}`. weather.refreshWeather() descarga como mucho cada 3 h (al abrir la app, al ir a Caja, al cambiar ajustes y al volver la conexión), sin esperar, con 8 s de límite y 10 min entre reintentos; si falla, se queda la caché sin avisar. Una caché de más de 48 h no se enseña. Al guardar emite 'change' {store:'kv', id:'weather'} y el calendario se redibuja.
	
- Lluvia en el calendario (weather.weatherMarks): solo hoy (si aún no hay sesión ni recuento) y los días que vienen. 🌧️ si ≥ 5 mm o código 63, 65, 81, 82, 95-99; 🌦️ si ≥ 1 mm o probabilidad ≥ 60 %; si no llueve, el cielo según el código WMO (weather.skyOf: ☀️ 🌤️ ☁️ 🌫️ 🌂 ❄️ ⛈️). A Open-Meteo solo va el nombre buscado o las coordenadas; las peticiones son de otro origen y sw.js no las toca.
	
- prefs.auto.never (songIds que el automático no propone nunca, ni de apertura; se suman a las excluidas de hoy con auto.autoExcluded), prefs.auto.openerInMiddle (por defecto true: la de apertura también entra en el azar de en medio) y prefs.auto.closersInMiddle (por defecto false). auto.middleOk(song, auto) dice si una canción puede salir en medio; leastRecentProposal recibe auto y closing para respetarlo.
- prefs.auto.closeWindowMin (por defecto 10 si no existe): en modo automático, minutos antes del final de la franja habitual en que empieza el cierre con las canciones "para el final".

## Pase en marcha (kv 'activePass')

`{sessionId, songId, songName, versionId, versionName, durationSec, marginSec, startedAt, endsAt, coins, bills, origin, position, prevSongId, prevSongName, placeId, log:[{t, kind:'coin'|'bill'}]}`

- Al parar o al llegar a cero se convierte en un registro de passes y se borra 'activePass'.
	
- session.saveActivePass es idempotente: si ya hay un pase de esa sesión con la misma canción y hora de inicio no lo duplica, y solo borra 'activePass' si sigue siendo ese pase. session.startSession no abre dos sesiones aunque se llame dos veces seguidas. repointPlace también cambia el sitio del pase en marcha.

## Contratos entre bloques

- Montaje: cada vista exporta mountX(el), se llama una vez al abrir su pestaña y se redibuja sola escuchando on('change', …) y on('prefs', …).
	
- auto.js: `proposeNext({sessionId, skip}) -> Promise<songId|null>`. La usa play.js.
	
- editors.js: `openPassEditor(passId)`, `openNoteEditor(noteId | null, {sessionId, placeId})`, `openSessionEditor(sessionId)`. Las usan Pases, Caja y Tocar.
	
- places.js: `openPlacePicker({onPick})`, `getCurrentPlaceId()`.
	
- session.js: `getCurrentSession()`, `startSession()`, `endSession()`, `ensureSessionForPass()`, `checkAutoClose()`.
	
- Exportaciones de más (bloque Tocar): session.js también saveActivePass, finalizeActivePass, renumberSession, repointPlace y la lógica pura leastRecentProposal (filtro "lo que llevo más sin tocar" sobre la propuesta del automático); places.js también suggestNearbyPlace, getPlacesMap, setCurrentPlaceId. caja.js: openCountEditor, openPhotoViewer, countsOfSession; calendar.js: openDaySheet, monthWeeks, normHiddenDays; weather.js: refreshWeather, getWeatherCache, searchCities y la lógica pura.
	
- stats.js y la lógica de auto.js no importan ui.js de forma estática (ui.js usa window al cargar): así se prueban en node. La presentación de estadísticas está en datos.js.
	
- Horas tocadas = duración de sesiones + manualHours de recuentos sin sesión (model.playedMs / manualMsOf), igual en Caja, calendario y Datos. Todo lo "por hora" (€/h, personas/h) usa model.rate(valor, ms): null con menos de 15 min (MIN_RATE_MS), y se muestra "–".
	
- session.js `overlapsOther(sesión, sesiones)`: el editor de sesión no guarda si se solapa con otra o si el fin es anterior al inicio (tampoco el de pase).
	
- settings.js: `registerSettingsSection({id, title, order, render(el)})`. Orden: 10 Repertorio, 20 Pases y sesiones, 30 Afinador, 40 Notas, 50 Modo automático, 60 Sitios, 70 Calendario, 75 Tiempo (lluvia), 90 Apariencia.
	
- Eventos del bus: 'change' {store, id, op}, 'prefs', 'tab', 'active-pass', 'db-blocked' (otra ventana bloquea la base), 'tick' now (reloj común cada 250 ms, lo emite app.js; lo usan la barra de arriba y Tocar).
	
- auto.js también exporta `isClosing({sessionId, prefs, autoClosing, now}) -> boolean` (cierre a mano o por hora), para el botón "Ir al cierre" / "✓ Cerrando".
