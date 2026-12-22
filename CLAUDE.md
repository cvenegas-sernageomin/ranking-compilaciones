# ranking-compilaciones — notas para Claude

PWA que ordena proyectos de mapas compilatorios con el IDC (C1 cobertura oficial, C2 entorno, C3 antecedentes,
C4 datos duros, C5 conflictos, C6 depósitos). En textos visibles no usar «ranking», «puesto» ni «empate». Worker `ranking-compilaciones-api` (cuenta geologiadechile, D1 `ranking-compilaciones`) en vivo; Pages
`cvenegas-sernageomin/ranking-compilaciones` desde la rama `gh-pages` = `git subtree split --prefix app -b gh-pages`. Ficha en memoria: `proyecto-ranking-compilaciones`.

## Estructura
- `app/` = lo que se publica (sin build). `idc.js` motor (mismo código en navegador y Node); `calc.js` Web Worker;
  `almacen.js` estado del equipo (D1 o localStorage); `kmz.js` KMZ/KML/GeoJSON/shapefile→proyectos; `shp.js` lector de shapefile en .zip
  sin librerías (geográficas o UTM en WGS84/SIRGAS; PSAD56/SAD69 se rechazan; registros con el mismo PROYECTO o NOMBRE = un proyecto); `metodologia.html` documento.
- `app/datos/inventario.json` lo genera `tools/precargar.py` (no editar a mano). `datos/proyectos.geojson` lo genera
  `tools/importar_kmz.py` y se copia a `app/datos/`.
- `worker/` Worker + D1 (`schema.sql`). `tests/idc.test.js` pruebas del motor.
- Fuentes de la precarga (solo lectura, otros repos): manifest de `cartas-geologicas-sernageomin`, `Geo_Repo_Maule_Sernageomin/datos/*.json`,
  PDF de `Generador de Cartas e Informes geologicos/Bibliografía`, `Andean-Geology/articulos.geojson`, catálogo de `publicaciones-sernageomin`, y edades de compilaciones en curso
  (`COMPILACIONES` en `precargar.py`: hoy `carta-ollague/04_salidas/sig/ollague_puntos.gpkg`, capa GB_GEOCRONOLOGIA, EPSG:31994).
  Al avanzar una compilación: correr `puntos.py` allá, luego `precargar.py --sin-red` aquí y publicar con versión nueva.
- Material analizado a mano: `datos/edades_extra.csv` (edades con coordenadas leídas de láminas y artículos; hoy las 18 del DT N.º 4
  Socompa-Pular 1991, 1 de Romero et al. 2026 y 10 de la Hoja Socompa SEGEMAR ubicadas por topónimo IGM), `datos/yacimientos_extra.csv`
  (30 ocurrencias del cuadro de la Hoja Socompa) y `CARTAS_EXTRA` en `precargar.py` (cartas oficiales solo en lámina, con bbox).
  Los antecedentes y descartes del análisis integrado van a D1 (API con el código de jefatura, X-Autor), no al inventario.
- Ubicación de referencias: `GENERICOS`, `AMBIGUOS` y `NO_UBICAR` en `precargar.py` (revisados título por título el 2026-12-22). `texto_topo()` y
  `textoTopo()` (idc.js) deben ser la misma regla. Tras regenerar, revisar las referencias nuevas ubicadas.
- `referencias[].huella` = la carta citada ya tiene huella: C1 no le supone cobertura. Descartar una obra descarta sus otras redacciones.
- `tools/datos.mjs` carga los insumos para las herramientas de consola (los mismos que la app).
- Un dato puntual cuya obra ya está citada con título (mismo primer apellido y año) no se cuenta de nuevo en C3.

## Roles (v3)
- Código de jefatura = el de `worker/.secretos.local` (sha256 en el secreto `EQUIPO_SHA256`): edita todo, guarda perfiles,
  agrega/quita proyectos, congela rankings y crea/revoca los códigos `PRY-XXXXX-XXXXX` de los jefes de proyecto (tabla `accesos`,
  solo el sha256). Con código de proyecto el nombre sale del código (X-Autor se ignora) y solo edita sus `pids`.
- Toda escritura deja una fila en `bitacora`; `GET /v1/estado` trae las 300 últimas. Esquema nuevo: `d1 execute --remote --file schema.sql` (idempotente).
- Probar permisos: script de 27 casos contra el Worker local (crear acceso, 403 en otro proyecto, 409 al mover un id, revocar → 401).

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
| Ranking en consola | `node tools/ranking_cli.mjs [--estado estado.json] [--detalle <id>]` (sin `--estado` no incluye lo del equipo y da otros valores) |
| Calibrar C4 | `node tools/calibrar.mjs` |
| Tests | `npm test` (~15 s: evalúa el inventario real) |
| Probar app | preview `ranking-app` (puerto 8802) + Worker local: `cd worker; ../../pwa-sync/node_modules/.bin/wrangler dev -c wrangler.dev.jsonc --port 8801 --ip 127.0.0.1` (código `prueba-local`) |
| Publicar | preguntar antes: las áreas PNG son planificación interna. Worker: `XDG_CONFIG_HOME` de geologiadechile, `d1 create`, `secret put EQUIPO_SHA256`, deploy |

## Verificar
- En el navegador: 9 filas en el ranking y «Calculado»; consola sin errores (los de `calc.js` viejo salen de la caché: recargar).
- Descartar una referencia cambia el IDC y aparece en `GET /v1/estado`.
