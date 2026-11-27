// Web Worker clásico: Turf se carga con importScripts y el motor con import() dinámico.
// Los mensajes se procesan en orden: el inventario se fija ANTES de cualquier await, y todas las
// evaluaciones esperan la misma promesa del motor (si no, una evaluación podía correr sin inventario).
importScripts('vendor/turf.min.js');
const motor = import('./idc.js');
let inv = null;

self.onmessage = async (e) => {
  const { tipo } = e.data;
  if (tipo === 'inventario') { inv = e.data.inv; return; }
  if (tipo !== 'evaluar') return;
  const { pid, feature, extra, clave } = e.data;
  try {
    const m = await motor;
    if (!inv) throw new Error('inventario no cargado');
    const r = m.evaluarProyecto(self.turf, feature, inv, extra);
    self.postMessage({ tipo: 'evaluado', pid, clave, r });
  } catch (err) {
    self.postMessage({ tipo: 'error', pid, mensaje: String(err && err.stack || err) });
  }
};
