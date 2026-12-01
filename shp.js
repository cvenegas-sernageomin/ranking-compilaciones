// Shapefile comprimido (.zip) → GeoJSON en WGS84, sin librerías (solo JSZip, ya incluido).
// Lee polígonos (.shp), atributos (.dbf, codificación del .cpg) y la proyección (.prj).
// Proyecciones aceptadas: geográficas o UTM/Transversa de Mercator sobre WGS84 o SIRGAS (GRS80 ≈ WGS84 a esta escala).
// PSAD56 o SAD69 se rechazan: el corrimiento de datum (~200-400 m) no se puede aplicar bien sin una grilla.

const A = 6378137, F = 1 / 298.257223563, E2 = F * (2 - F), EP2 = E2 / (1 - E2);

/** Transversa de Mercator inversa (Snyder 1987, ec. 8-18 a 8-25). x, y en metros → [lon, lat] en grados. */
export function tmInversa(x, y, { lon0, k0 = 0.9996, fe = 500000, fn = 10000000, lat0 = 0 }) {
  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  const m0 = mArco(lat0 * Math.PI / 180);
  const m = m0 + (y - fn) / k0;
  const mu = m / (A * (1 - E2 / 4 - 3 * E2 ** 2 / 64 - 5 * E2 ** 3 / 256));
  const p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const s = Math.sin(p1), c = Math.cos(p1), t = Math.tan(p1);
  const c1 = EP2 * c * c, t1 = t * t, n1 = A / Math.sqrt(1 - E2 * s * s), r1 = A * (1 - E2) / (1 - E2 * s * s) ** 1.5;
  const d = (x - fe) / (n1 * k0);
  const lat = p1 - (n1 * t / r1) * (d * d / 2 - (5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * EP2) * d ** 4 / 24
    + (61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * EP2 - 3 * c1 * c1) * d ** 6 / 720);
  const lon = (d - (1 + 2 * t1 + c1) * d ** 3 / 6 + (5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * EP2 + 24 * t1 * t1) * d ** 5 / 120) / c;
  return [lon0 + lon * 180 / Math.PI, lat * 180 / Math.PI];
}
function mArco(p) {
  return A * ((1 - E2 / 4 - 3 * E2 ** 2 / 64 - 5 * E2 ** 3 / 256) * p - (3 * E2 / 8 + 3 * E2 ** 2 / 32 + 45 * E2 ** 3 / 1024) * Math.sin(2 * p)
    + (15 * E2 ** 2 / 256 + 45 * E2 ** 3 / 1024) * Math.sin(4 * p) - (35 * E2 ** 3 / 3072) * Math.sin(6 * p));
}

/** .prj (WKT) → función [x, y] → [lon, lat]. Lanza un error legible si la proyección no se puede usar. */
export function proyeccionDePrj(wkt, muestra) {
  if (!wkt) {
    // sin .prj: se acepta solo si las coordenadas son claramente geográficas
    if (muestra && Math.abs(muestra[0]) <= 180 && Math.abs(muestra[1]) <= 90) return (p) => p;
    throw new Error('El shapefile no trae .prj y las coordenadas no son geográficas: agrega el .prj al zip');
  }
  const w = wkt.toUpperCase();
  if (/PSAD|PROVISIONAL_S(OUTH)?_AMERICAN|SAD_?69|SOUTH_AMERICAN_1969|SAD69/.test(w))
    throw new Error('El shapefile está en PSAD56 o SAD69: reproyéctalo a WGS84 o SIRGAS (por ejemplo, UTM 19S) antes de cargarlo');
  if (!/WGS|SIRGAS|GRS_?1980|GRS 1980/.test(w))
    throw new Error('Datum no reconocido en el .prj: usa WGS84 o SIRGAS');
  if (!/PROJCS|PROJCRS/.test(w)) return (p) => p;   // geográficas
  if (!/TRANSVERSE_MERCATOR|TRANSVERSE MERCATOR/.test(w))
    throw new Error('Proyección no soportada: usa coordenadas geográficas o UTM');
  const par = (n) => { const m = w.match(new RegExp(`PARAMETER\\["${n}",\\s*(-?[\\d.]+)`)); return m ? Number(m[1]) : null; };
  const lon0 = par('CENTRAL_MERIDIAN') ?? par('LONGITUDE_OF_CENTER');
  if (lon0 == null) throw new Error('El .prj no trae meridiano central');
  const opc = { lon0, k0: par('SCALE_FACTOR') ?? 0.9996, fe: par('FALSE_EASTING') ?? 500000, fn: par('FALSE_NORTHING') ?? 0,
    lat0: par('LATITUDE_OF_ORIGIN') ?? 0 };
  return ([x, y]) => tmInversa(x, y, opc);
}

/** .shp → lista de geometrías (MultiPolygon en coordenadas originales, o null si el registro no es polígono). */
export function leerShp(buf) {
  const v = new DataView(buf);
  if (v.getInt32(0, false) !== 9994) throw new Error('El .shp no es un shapefile válido');
  const tipo = v.getInt32(32, true);
  if (![5, 15, 25].includes(tipo)) throw new Error('El shapefile no es de polígonos (las áreas de proyecto deben ser polígonos)');
  const out = [];
  let o = 100;
  while (o + 8 <= buf.byteLength) {
    const largo = v.getInt32(o + 4, false) * 2; o += 8;
    const t = v.getInt32(o, true);
    if (t === 0) { out.push(null); o += largo; continue; }          // registro nulo
    const nPartes = v.getInt32(o + 36, true), nPuntos = v.getInt32(o + 40, true);
    const partes = []; for (let i = 0; i < nPartes; i++) partes.push(v.getInt32(o + 44 + 4 * i, true));
    const p0 = o + 44 + 4 * nPartes;
    const anillos = partes.map((ini, i) => {
      const fin = i + 1 < nPartes ? partes[i + 1] : nPuntos;
      const r = []; for (let j = ini; j < fin; j++) r.push([v.getFloat64(p0 + 16 * j, true), v.getFloat64(p0 + 16 * j + 8, true)]);
      return r;
    });
    out.push(armarPoligonos(anillos));
    o += largo;
  }
  return out;
}

// En el shapefile los anillos exteriores van en sentido horario y los huecos al revés.
const areaFirmada = (r) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return s / 2; };
function dentro([x, y], r) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++)
    if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
  return c;
}
function armarPoligonos(anillos) {
  const ext = [], huecos = [];
  for (const r of anillos) (areaFirmada(r) < 0 ? ext : huecos).push(r);   // < 0 con esta fórmula = horario
  if (!ext.length) return { type: 'MultiPolygon', coordinates: huecos.map(h => [h]) };   // archivo con el sentido invertido
  const polis = ext.map(r => [r]);
  for (const h of huecos) (polis.find(p => dentro(h[0], p[0])) || polis[0]).push(h);
  return { type: 'MultiPolygon', coordinates: polis };
}

/** .dbf → lista de objetos con los atributos. */
export function leerDbf(buf, codificacion = 'windows-1252') {
  const v = new DataView(buf), dec = new TextDecoder(codificacion);
  const n = v.getUint32(4, true), largoCab = v.getUint16(8, true), largoReg = v.getUint16(10, true);
  const campos = [];
  for (let o = 32; o < largoCab - 1 && v.getUint8(o) !== 0x0d; o += 32) {
    const nombre = dec.decode(new Uint8Array(buf, o, 11)).replace(/\0.*$/s, '').trim();
    campos.push({ nombre, tipo: String.fromCharCode(v.getUint8(o + 11)), largo: v.getUint8(o + 16) });
  }
  const filas = [];
  for (let i = 0; i < n; i++) {
    let o = largoCab + i * largoReg + 1;   // el primer byte marca registros borrados
    const f = {};
    for (const c of campos) {
      const txt = dec.decode(new Uint8Array(buf, o, c.largo)).trim(); o += c.largo;
      f[c.nombre] = 'NFO'.includes(c.tipo) ? (txt === '' ? null : Number(txt)) : txt;
    }
    filas.push(f);
  }
  return filas;
}

/** zip con uno o más shapefiles → FeatureCollection en WGS84 (solo polígonos). */
export async function shapefileDeZip(file) {
  const zip = await window.JSZip.loadAsync(file);
  const nombres = Object.keys(zip.files).filter(n => !zip.files[n].dir && !/__MACOSX/.test(n));
  const shps = nombres.filter(n => n.toLowerCase().endsWith('.shp'));
  if (!shps.length) throw new Error('El zip no trae ningún .shp');
  const feats = [];
  for (const shp of shps) {
    const base = shp.slice(0, -4).toLowerCase();
    const hermano = (ext) => nombres.find(n => n.toLowerCase() === base + ext);
    const geoms = leerShp(await zip.files[shp].async('arraybuffer'));
    const dbf = hermano('.dbf'), prj = hermano('.prj'), cpg = hermano('.cpg');
    const cod = cpg ? (await zip.files[cpg].async('string')).trim().toLowerCase().replace(/^(utf-?8|65001)$/, 'utf-8') : 'windows-1252';
    let atr = [];
    if (dbf) { try { atr = leerDbf(await zip.files[dbf].async('arraybuffer'), cod); } catch { atr = leerDbf(await zip.files[dbf].async('arraybuffer')); } }
    const primera = geoms.find(Boolean)?.coordinates[0][0][0];
    const aWgs = proyeccionDePrj(prj ? await zip.files[prj].async('string') : '', primera);
    geoms.forEach((g, i) => {
      if (!g) return;
      const coords = g.coordinates.map(pol => pol.map(r => r.map(p => aWgs(p))));
      const fuera = coords.flat(2).some(([x, y]) => !(Math.abs(x) <= 180 && Math.abs(y) <= 90));
      if (fuera) throw new Error('Las coordenadas no quedaron en grados: revisa el .prj del shapefile');
      feats.push({ type: 'Feature', properties: { ...(atr[i] || {}), _capa: shp.split('/').pop().slice(0, -4) },
        geometry: { type: 'MultiPolygon', coordinates: coords } });
    });
  }
  return { type: 'FeatureCollection', features: feats };
}
