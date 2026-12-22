// Los mismos insumos que carga la PWA, para las herramientas de consola: inventario + depósitos (C6) + límite de Chile,
// y lo del equipo (estado.json = GET /v1/estado con código) en la forma que espera evaluarProyecto().
import { readFileSync } from 'node:fs';
const leer = (u) => JSON.parse(readFileSync(u instanceof URL ? u : String(u), 'utf8'));
const app = (f) => new URL(`../app/datos/${f}`, import.meta.url);
export function insumos(inventario = app('inventario.json')) {
  return { inv: { ...leer(inventario), depositos: leer(app('depositos.json')), chile: leer(app('chile_norte.geojson')) }, proyectos: leer(app('proyectos.geojson')).features };
}
export function delEquipo(ruta) {
  const est = ruta ? leer(ruta) : { ajustes: [], descartes: [], antecedentes: [] };
  return (pid) => ({
    ...Object.fromEntries(est.ajustes.filter(a => a.pid === pid).map(a => [a.clave, JSON.parse(a.valor)])),
    descartadas: est.descartes.filter(d => d.pid === pid).map(d => d.ref),
    manuales: est.antecedentes.filter(a => a.pid === pid).map(a => ({ ...a.datos, _id: a.id, autorFicha: a.autor })),
  });
}
/** La escala ajustada por el equipo reemplaza a la del proyecto, igual que en la app. */
export const conEscala = (f, ex) => ex.escala ? { ...f, properties: { ...f.properties, escala: Number(ex.escala) } } : f;
