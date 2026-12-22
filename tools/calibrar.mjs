// Calibración empírica: ¿qué fracción de celdas de 1 km tiene dato en una carta 1:100.000 PUBLICADA?
// En dataciones, cada celda vale la mejor calidad por método que tenga, igual que C4 (así f0 y el dato se miden con la misma vara).
// Usa todos los puntos del visor (no solo los de la zona), sobre las huellas de las cartas GB con datos.
import { readFileSync } from 'node:fs';
import { PARAM } from '../app/idc.js';
const V = '../Geo_Repo_Maule_Sernageomin/datos/';
const M = JSON.parse(readFileSync('../cartas-geologicas-sernageomin/manifest.json')).mapas;
const tipos = ['geocronologia', 'estructuras', 'fosiles', 'yacimientos'];
const D = Object.fromEntries(tipos.map(t => { const d = JSON.parse(readFileSync(V + t + '.json')); return [t, d]; }));
const columna = (d, k) => (i) => { const c = d[k], j = c?.v ? c.v[i] : null; return c?.v ? (j == null || j < 0 ? null : c.d[j]) : c?.[i]; };
const res = Object.fromEntries(tipos.map(t => [t, []]));
for (const m of M) {
  if (!/^GB-/.test(m.informe || '') || m.escala !== '1:100.000') continue;
  const { w, s, e, n } = m.bounds, lat = (s + n) / 2;
  const dx = 1 / (111.32 * Math.cos(lat * Math.PI / 180)), dy = 1 / 110.57;   // 1 km en grados
  const nc = Math.round((e - w) / dx) * Math.round((n - s) / dy);
  let alguno = false; const fr = {};
  for (const t of tipos) {
    const d = D[t], celdas = new Map(), met = t === 'geocronologia' ? columna(d, 'metodo') : null;
    for (let i = 0; i < d.n; i++) {
      const x = d.lon[i] / d.esc, y = d.lat[i] / d.esc;
      if (x >= w && x < e && y >= s && y < n) {
        const k = `${Math.floor((x - w) / dx)}|${Math.floor((y - s) / dy)}`, c = met ? (PARAM.metodo[met(i)] ?? PARAM.metodoOtro) : 1;
        if ((celdas.get(k) ?? 0) < c) celdas.set(k, c);
      }
    }
    fr[t] = [...celdas.values()].reduce((s, c) => s + c, 0) / nc; if (celdas.size) alguno = true;
  }
  if (alguno) for (const t of tipos) res[t].push(fr[t]);
}
const q = (a, p) => { const b = [...a].sort((x, y) => x - y); return b[Math.floor(p * (b.length - 1))]; };
for (const t of tipos) console.log(t.padEnd(14), 'n', res[t].length, 'p25', q(res[t], .25).toFixed(4), 'mediana', q(res[t], .5).toFixed(4), 'p75', q(res[t], .75).toFixed(4));
