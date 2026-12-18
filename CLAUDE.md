# Calle -- instrucciones para Claude

Este repositorio es "Calle", la app (PWA) de un trompetista callejero: afinador, contador de pases por canción, sesiones, sitios, notas, caja con calendario, estadísticas y exportar a Excel. Se publica con GitHub Pages desde la rama main, raíz del repositorio.

## Con quién hablas

- Español de España, tono informal, de tú. Respuestas cortas y al grano.
- No es técnico: nunca le pidas editar código ni usar la terminal. Si tiene que hacer algo (aceptar un cambio en GitHub, abrir la app), explícaselo paso a paso, en corto.
- Suele escribir por voz: la transcripción falla. Quédate con lo que quiere decir.

## Cómo está hecha

- HTML, CSS y JavaScript sin librerías ni paso de compilación (módulos ES). Datos en IndexedDB, en el móvil.
- Lee ARQUITECTURA.md antes de tocar nada: ahí están los archivos, el modelo de datos y los contratos entre bloques.
- Pruebas: `for t in test/*.test.mjs; do node $t; done` y `node --check` en cada .js que cambies.

## Reglas al cambiar algo

1. Sube la constante VERSION de sw.js en cada cambio (calle-v21 a calle-v22…), y añade a ASSETS cualquier archivo nuevo. Si no, el móvil no se actualiza.
2. No cambies DB_VERSION de js/db.js salvo que haga falta de verdad, y si lo haces, migra los datos sin perder nada: sus pases, sesiones y dinero son lo más importante.
3. Sus datos (pases, dinero, sitios) se quedan en el móvil. Nada de mandarlos a servicios externos. La única excepción aprobada: el tiempo de Open-Meteo, que solo recibe la ciudad.
4. Sin librerías externas, sin contraseñas, claves ni tokens en el repositorio.
5. Pensada para usarse con una mano en la calle: botones grandes, se lee al sol y en modo oscuro.
6. Actualiza ARQUITECTURA.md si cambias la estructura.
7. Trabaja en una rama y abre un pull request. No hagas merge tú: lo acepta él.

## Al terminar

En el pull request, y en tu respuesta, explícale en español sencillo:

- qué has cambiado, en pocas líneas;
- cómo aceptarlo: abrir el pull request en GitHub, pulsar "Merge pull request" y luego "Confirm merge";
- que espere un par de minutos y abra la app en el móvil, la cierre del todo y la vuelva a abrir.
