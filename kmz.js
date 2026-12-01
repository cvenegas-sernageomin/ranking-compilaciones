import { shapefileDeZip } from './shp.js';

// KMZ / KML / GeoJSON / shapefile en .zip → proyectos. Misma regla que tools/importar_kmz.py:
// cada carpeta es un proyecto; cada polígono suelto en la raíz es un proyecto propio;
// una hoja repetida (mismo código) queda en su carpeta.

const slug = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

function atributos(desc) {
  // tabla HTML de ArcGIS: la primera celda es el título; luego pares campo/valor
  const celdas = [...(desc || '').matchAll(/<td>([\s\S]*?)<\/td>/g)].map(m => m[1].replace(/<[^>]+>/g, '').trim());
  const a = {};
  for (let i = 1; i + 1 < celdas.length; i += 2) a[celdas[i]] = celdas[i + 1];
  return a;
}

function anillos(pm) {
  return [...pm.getElementsByTagName('Polygon')].map(poly => {
    const out = poly.getElementsByTagName('outerBoundaryIs')[0] || poly;
    const txt = out.getElementsByTagName('coordinates')[0].textContent.trim();
    return [txt.split(/\s+/).map(p => p.split(',').slice(0, 2).map(Number))];
  });
}

function hoja(pm) {
  const desc = pm.getElementsByTagName('description')[0]?.textContent;
  const a = atributos(desc);
  const nombre = (a.NOMBRE || pm.getElementsByTagName('name')[0]?.textContent || '').trim();
  return {
    codigo: a.CODIGO_IGM || '', codigo_igm: a.CODIGO || '', estado: a.ESTADO || '',
    nombre: nombre.toLowerCase().replace(/(^|[\s-])\S/g, s => s.toUpperCase()),
    geofisica: /^s[ií]$/i.test(a.GEOFISICA || ''), poligonos: anillos(pm),
  };
}

const hijos = (el, tag) => [...el.children].filter(c => c.localName === tag);

export function proyectosDeKml(texto, escalaDefecto = 100000) {
  const doc = new DOMParser().parseFromString(texto, 'application/xml');
  let base = doc.getElementsByTagName('Document')[0] || doc.documentElement;
  // si el documento envuelve todo en una sola carpeta, esa es la raíz real
  const carpetas0 = hijos(base, 'Folder');
  if (carpetas0.length === 1 && !hijos(base, 'Placemark').length) base = carpetas0[0];
  const grupos = new Map();
  for (const f of hijos(base, 'Folder')) {
    const nombre = hijos(f, 'name')[0]?.textContent.trim() || 'Proyecto';
    grupos.set(nombre, [...f.getElementsByTagName('Placemark')].map(hoja).filter(h => h.poligonos.length));
  }
  const enCarpeta = new Set([...grupos.values()].flat().map(h => h.codigo).filter(Boolean));
  for (const pm of hijos(base, 'Placemark')) {
    const h = hoja(pm);
    if (!h.poligonos.length || (h.codigo && enCarpeta.has(h.codigo))) continue;
    grupos.set(h.nombre || h.codigo || `Hoja ${grupos.size + 1}`, [h]);
  }
  return [...grupos.entries()].filter(([, hs]) => hs.length).map(([nombre, hs]) => ({
    type: 'Feature',
    properties: {
      id: slug(nombre), nombre: nombre[0].toUpperCase() + nombre.slice(1), escala: escalaDefecto,
      hojas: hs.map(({ poligonos, ...h }) => h),
    },
    geometry: { type: 'MultiPolygon', coordinates: hs.flatMap(h => h.poligonos) },
  }));
}

// Shapefile: los registros con el mismo valor en PROYECTO (o, si no existe, NOMBRE) forman un solo proyecto,
// como las carpetas de un KMZ; sin esos campos, cada registro es un proyecto.
const CAMPO_PROY = ['PROYECTO', 'NOMBRE_PROY', 'NOMBRE', 'NAME', 'NOM'];
function proyectosDeShp(fc, escalaDefecto) {
  const clave = (f) => { const k = Object.keys(f.properties); return CAMPO_PROY.map(c => k.find(x => x.toUpperCase() === c)).find(Boolean); };
  const grupos = new Map();
  fc.features.forEach((f, i) => {
    const c = clave(f), nombre = String((c && f.properties[c]) || `${f.properties._capa} ${i + 1}`).trim();
    if (!grupos.has(nombre)) grupos.set(nombre, []);
    grupos.get(nombre).push(f);
  });
  const val = (p, n) => { const k = Object.keys(p).find(x => x.toUpperCase() === n); return k ? p[k] : undefined; };
  return [...grupos.entries()].map(([nombre, fs]) => ({
    type: 'Feature',
    properties: {
      id: slug(nombre), nombre: nombre[0].toUpperCase() + nombre.slice(1),
      escala: Number(val(fs[0].properties, 'ESCALA')) || escalaDefecto,
      // mismos campos que la grilla PNG del KMZ, si vienen (código, estado, geofísica)
      hojas: fs.some(f => val(f.properties, 'CODIGO') != null) ? fs.map(f => ({
        codigo: String(val(f.properties, 'CODIGO_IGM') ?? ''), codigo_igm: String(val(f.properties, 'CODIGO') ?? ''),
        estado: String(val(f.properties, 'ESTADO') ?? ''), nombre: String(val(f.properties, 'NOMBRE') ?? ''),
        geofisica: /^s[ií]$/i.test(String(val(f.properties, 'GEOFISICA') ?? '')) })) : [],
    },
    geometry: { type: 'MultiPolygon', coordinates: fs.flatMap(f => f.geometry.coordinates) },
  }));
}

export async function leerArchivo(file, escalaDefecto) {
  const nombre = file.name.toLowerCase();
  if (nombre.endsWith('.zip')) return proyectosDeShp(await shapefileDeZip(file), escalaDefecto);
  if (nombre.endsWith('.shp')) throw new Error('Comprime en un .zip el .shp junto con el .dbf, el .shx y el .prj');
  if (nombre.endsWith('.kmz')) {
    const zip = await window.JSZip.loadAsync(file);
    const kml = Object.keys(zip.files).find(n => n.toLowerCase().endsWith('.kml'));
    if (!kml) throw new Error('El KMZ no trae un .kml adentro');
    return proyectosDeKml(await zip.files[kml].async('string'), escalaDefecto);
  }
  if (nombre.endsWith('.kml')) return proyectosDeKml(await file.text(), escalaDefecto);
  if (nombre.endsWith('.geojson') || nombre.endsWith('.json')) {
    const gj = JSON.parse(await file.text());
    const feats = gj.type === 'FeatureCollection' ? gj.features : [gj];
    return feats.filter(f => /Polygon$/.test(f.geometry?.type || '')).map((f, i) => {
      const nombre = f.properties?.nombre || f.properties?.name || f.properties?.NOMBRE || `Proyecto ${i + 1}`;
      return { type: 'Feature', geometry: f.geometry,
        properties: { id: slug(nombre), nombre, escala: Number(f.properties?.escala) || escalaDefecto, hojas: [] } };
    });
  }
  throw new Error('Formato no reconocido: usa KMZ, KML, GeoJSON o un shapefile comprimido en .zip');
}
