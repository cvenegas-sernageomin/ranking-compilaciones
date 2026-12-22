// Sensibilidad del ranking al ancho del anillo (C2), con el estado del equipo (D1). Uso: node tools/sensibilidad_anillo.mjs estado.json (GET /v1/estado)
import * as turf from '@turf/turf';
import { evaluarProyecto, idc, PARAM } from '../app/idc.js';
import { insumos, delEquipo, conEscala } from './datos.mjs';
const { inv, proyectos: P } = insumos();
const extraDe = delEquipo(process.argv[2]);
const casos = [];
for (const frac of [0.3, 0.5, 0.7]) for (const min of [10, 20, 30]) casos.push({ frac, min });
const res = {};
for (const { frac, min } of casos) {
  const Pm = { ...PARAM, anilloFrac: frac, anilloMinKm: min };
  const ev = P.map(f => { const e = evaluarProyecto(turf, conEscala(f, extraDe(f.properties.id)), inv, extraDe(f.properties.id), Pm); return { id: e.id, n: e.nombre, c2: e.comp.c2.valor, v: idc(e.comp), km: e.anilloKm }; });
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
