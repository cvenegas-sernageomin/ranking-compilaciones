// A5 de la auditoría: ¿cuánto se aleja la combinación 1 − Π(1 − cobertura_i) de C1 de la superficie realmente
// cubierta (unión geométrica de las huellas dentro del proyecto)? Solo cartas con huella; sin calidad (q = 1).
// Histórico: esa combinación se usó hasta la v16; desde la v17 C1 es la mejor calidad en cada punto (mejorCalidad en idc.js).
// Uso: node tools/comparar_union_c1.mjs
import { readFileSync } from 'node:fs';
import * as turf from '@turf/turf';
const inv = JSON.parse(readFileSync('app/datos/inventario.json'));
const P = JSON.parse(readFileSync('datos/proyectos.geojson')).features;
console.log('proyecto'.padEnd(36), 'cartas', 'suma_cob', '1-Π(1-c)', 'unión real', 'diferencia');
for (const f of P) {
  const area = turf.area(f);
  const trozos = [];
  for (const c of inv.cartas) {
    const i = turf.intersect(turf.featureCollection([f, turf.bboxPolygon(c.bbox)]));
    if (i && turf.area(i) / area >= 0.005) trozos.push(i);
  }
  const cobs = trozos.map(t => turf.area(t) / area);
  const prob = 1 - cobs.reduce((p, x) => p * (1 - x), 1);
  let u = null;
  for (const t of trozos) u = u ? turf.union(turf.featureCollection([u, t])) : t;
  const real = u ? turf.area(u) / area : 0;
  console.log(f.properties.nombre.slice(0, 35).padEnd(36), String(trozos.length).padStart(6),
    cobs.reduce((a, b) => a + b, 0).toFixed(3).padStart(8), prob.toFixed(3).padStart(8), real.toFixed(3).padStart(10), (prob - real).toFixed(3).padStart(10));
}
