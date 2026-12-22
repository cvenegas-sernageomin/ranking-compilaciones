// Ranking desde la consola (mismo motor que la PWA). Uso: node tools/ranking_cli.mjs [--estado estado.json] [--detalle id]
// --estado: GET /v1/estado con código; sin él se ve solo lo precargado, no lo que registró el equipo.
import * as turf from '@turf/turf';
import { evaluarProyecto, idc, montecarlo, PESOS_DEFECTO } from '../app/idc.js';
import { insumos, delEquipo, conEscala } from './datos.mjs';
const { inv, proyectos: P } = insumos();
const iE = process.argv.indexOf('--estado'), extra = delEquipo(iE > 0 ? process.argv[iE + 1] : null);
const t0 = Date.now();
const ev = Object.fromEntries(P.map(f => [f.properties.id, evaluarProyecto(turf, conEscala(f, extra(f.properties.id)), inv, extra(f.properties.id))]));
const mc = montecarlo(Object.fromEntries(Object.entries(ev).map(([k, v]) => [k, v.comp])), PESOS_DEFECTO, 1000);
const f = (x) => x.toFixed(2);
const filas = Object.values(ev).map(e => ({ ...e, v: idc(e.comp) })).sort((a, b) => b.v - a.v);
console.log('proyecto                          escala   km²    C1   C2   C3   C4   C6   IDC   rango(90%)');
for (const e of filas) {
  const c = e.comp, m = mc[e.id];
  console.log(`${e.nombre.padEnd(32)} 1:${(e.escala/1000)}k ${String(Math.round(e.areaKm2)).padStart(6)}  ${f(c.c1.valor)} ${f(c.c2.valor)} ${f(c.c3.valor)} ${f(c.c4.valor)} ${c.c6.valor == null ? ' —  ' : f(c.c6.valor)}  ${f(e.v)}  ${m.mediana} [${m.p05}-${m.p95}]`);
}
console.log(`(${Date.now() - t0} ms)`);
const d = process.argv.indexOf('--detalle');
if (d > 0) { const e = ev[process.argv[d + 1]]; console.log(JSON.stringify({ c1: e.comp.c1.detalle.slice(0, 8), c2: e.comp.c2.detalle.slice(0, 8), c3: { suma: e.comp.c3.suma, x0: e.comp.c3.x0, n: e.comp.c3.detalle.length }, c4: e.comp.c4 }, null, 1)); }
