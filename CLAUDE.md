# ranking-compilaciones — notas para Claude

PWA que rankea proyectos de mapas compilatorios con el IDC (C1 cobertura oficial, C2 entorno, C3 antecedentes,
C4 datos duros, C5 conflictos). Worker `ranking-compilaciones-api` (cuenta geologiadechile, D1 `ranking-compilaciones`) en vivo; Pages
`cvenegas-sernageomin/ranking-compilaciones` desde la rama `gh-pages` = `git subtree split --prefix app -b gh-pages`. Ficha en memoria: `proyecto-ranking-compilaciones`.

## Estructura
- `app/` = lo que se publica (sin build). `idc.js` motor (mismo código en navegador y Node); `calc.js` Web Worker;
  `almacen.js` estado del equipo (D1 o localStorage); `kmz.js` KMZ→proyectos; `metodologia.html` documento.
- `app/datos/inventario.json` lo genera `tools/precargar.py` (no editar a mano). `datos/proyectos.geojson` lo genera
  `tools/importar_kmz.py` y se copia a `app/datos/`.
- `worker/` Worker + D1 (`schema.sql`). `tests/idc.test.js` pruebas del motor.
- Fuentes de la precarga (solo lectura, otros repos): manifest de `cartas-geologicas-sernageomin`, `Geo_Repo_Maule_Sernageomin/datos/*.json`,
  PDF de `Generador de Cartas e Informes geologicos/Bibliografía`, `Andean-Geology/articulos.geojson`, catálogo de `publicaciones-sernageomin`.

## Cada cambio
- Subir juntos `APP_VER` (app.js, también en la URL del Worker de cálculo) y `VER` en `sw.js` (y `calc.js?v=` en ARCHIVOS).
- Las referencias tienen `id` estable (sha1 de autor|año|título): los descartes del equipo apuntan a él. No cambiar `clave_ref()`
  sin migrar los descartes en D1.
- Cambiar una constante de `PARAM` en `idc.js` = cambiar la metodología: actualizar `metodologia.html` y correr `npm test`.

## Reglas del usuario
- Verificar contra la fuente (PDF, conteos independientes), no contra lo que devuelve el propio motor.
- Pruebas que puedan fallar. Terminología: revisar textos con el agente `geologo`.

## Comandos
| Tarea | Cómo |
|---|---|
| Importar áreas | `python tools/importar_kmz.py "<ruta>.kmz"` y copiar `datos/proyectos.geojson` a `app/datos/` |
| Precargar | `python tools/precargar.py` (`--sin-red` usa la caché de topónimos IGM) |
| Ranking en consola | `node tools/ranking_cli.mjs [--detalle <id>]` |
| Calibrar C4 | `node tools/calibrar.mjs` |
| Tests | `npm test` (~45 s: evalúa el inventario real) |
| Probar app | preview `ranking-app` (puerto 8802) + Worker local: `cd worker; ../../pwa-sync/node_modules/.bin/wrangler dev -c wrangler.dev.jsonc --port 8801 --ip 127.0.0.1` (código `prueba-local`) |
| Publicar | preguntar antes: las áreas PNG son planificación interna. Worker: `XDG_CONFIG_HOME` de geologiadechile, `d1 create`, `secret put EQUIPO_SHA256`, deploy |

## Verificar
- En el navegador: 9 filas en el ranking y «Calculado»; consola sin errores (los de `calc.js` viejo salen de la caché: recargar).
- Descartar una referencia cambia el IDC y aparece en `GET /v1/estado`.
