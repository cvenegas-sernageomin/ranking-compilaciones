// Sensibilidad del ranking al ancho del anillo (C2), con el estado del equipo (D1). Uso: node tools/sensibilidad_anillo.mjs estado.json (GET /v1/estado)
import { readFileSync } from 'node:fs';
import * as turf from '@turf/turf';
import { evaluarProyecto, idc, PARAM } from '../app/idc.js';
const inv = JSON.parse(readFileSync('app/datos/inventario.json'));
const est = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const P = JSON.parse(readFileSync('datos/proyectos.geojson')).features;
const extraDe = (pid) => ({
  ...Object.fromEntries(est.ajustes.filter(a => a.pid === pid).map(a => [a.clave, JSON.parse(a.valor)])),
  descartadas: est.descartes.filter(d => d.pid === pid).map(d => d.ref),
  manuales: est.antecedentes.filter(a => a.pid === pid).map(a => ({ ...(typeof a.datos === 'string' ? JSON.parse(a.datos) : a.datos), _id: a.id })),
});
const casos = [];
for (const frac of [0.3, 0.5, 0.7]) for (const min of [10, 20, 30]) casos.push({ frac, min });
const res = {};
for (const { frac, min } of casos) {
  const Pm = { ...PARAM, anilloFrac: frac, anilloMinKm: min };
  const ev = P.map(f => { const e = evaluarProyecto(turf, f, inv, extraDe(f.properties.id), Pm); return { id: e.id, n: e.nombre, c2: e.comp.c2.valor, v: idc(e.comp), km: e.anilloKm }; });
  ev.sort((a, b) => b.v - a.v).forEach((e, i) => { e.rank = i + 1; });
  res[`${frac}/${min}`] = Object.fromEntries(ev.map(e => [e.id, e]));
}
const base = res['0.5/20'];
const ids = Object.values(base).sort((a, b) => a.rank - b.rank).map(e => e.id);
console.log('frac/min   ' + ids.map(i => base[i].n.slice(0, 9).padEnd(10)).join(''));
for (const k of Object.keys(res)) {
  console.log(k.padEnd(10) + ' ' + ids.map(i => `${res[k][i].rank}:${res[k][i].v.toFixed(3)}`.padEnd(10)).join(''));
}
console.log('\nC2 por caso (0.3/20 · 0.5/20 · 0.7/20) y ancho del anillo en km:');
for (const i of ids) console.log(base[i].n.slice(0, 30).padEnd(31), ['0.3/20', '0.5/20', '0.7/20'].map(k => `${res[k][i].c2.toFixed(3)} (${Math.round(res[k][i].km)} km)`).join('  '));
