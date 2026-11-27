// Calibración empírica: ¿qué fracción de celdas de 1 km tiene dato en una carta 1:100.000 PUBLICADA?
// Usa todos los puntos del visor (no solo los de la zona), sobre las huellas de las cartas GB con datos.
import { readFileSync } from 'node:fs';
const V = '../Geo_Repo_Maule_Sernageomin/datos/';
const M = JSON.parse(readFileSync('../cartas-geologicas-sernageomin/manifest.json')).mapas;
const tipos = ['geocronologia', 'estructuras', 'fosiles', 'yacimientos'];
const D = Object.fromEntries(tipos.map(t => { const d = JSON.parse(readFileSync(V + t + '.json')); return [t, d]; }));
const res = Object.fromEntries(tipos.map(t => [t, []]));
for (const m of M) {
  if (!/^GB-/.test(m.informe || '') || m.escala !== '1:100.000') continue;
  const { w, s, e, n } = m.bounds, lat = (s + n) / 2;
  const dx = 1 / (111.32 * Math.cos(lat * Math.PI / 180)), dy = 1 / 110.57;   // 1 km en grados
  const nc = Math.round((e - w) / dx) * Math.round((n - s) / dy);
  let alguno = false; const fr = {};
  for (const t of tipos) {
    const d = D[t], set = new Set();
    for (let i = 0; i < d.n; i++) {
      const x = d.lon[i] / d.esc, y = d.lat[i] / d.esc;
      if (x >= w && x < e && y >= s && y < n) set.add(`${Math.floor((x - w) / dx)}|${Math.floor((y - s) / dy)}`);
    }
    fr[t] = set.size / nc; if (set.size) alguno = true;
  }
  if (alguno) for (const t of tipos) res[t].push(fr[t]);
}
const q = (a, p) => { const b = [...a].sort((x, y) => x - y); return b[Math.floor(p * (b.length - 1))]; };
for (const t of tipos) console.log(t.padEnd(14), 'n', res[t].length, 'p25', q(res[t], .25).toFixed(4), 'mediana', q(res[t], .5).toFixed(4), 'p75', q(res[t], .75).toFixed(4));
