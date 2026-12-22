// Índice de Disponibilidad para Compilación (IDC).
// Mismo código en el navegador (turf global) y en Node (turf inyectado en las pruebas).
// Cada componente devuelve {valor: 0..1, detalle: [...]} para poder auditar de dónde sale el número.

export const PARAM = {
  // C1/C2: calidad de una carta oficial
  edad: [[2000, 1.0], [1980, 0.85], [0, 0.7]],          // año ≥ umbral → factor
  expEscala: 0.7,                                       // carta menos detallada que el proyecto: (E/e)^0.7
  sinGdb: 0.9,                                          // carta sin GDB (solo lámina)
  coberturaCitada: 0.3,                                 // carta oficial citada sin huella: se supone que cubre 30 %
  escalaDesconocida: 0.8,                               // y a escala no declarada
  // C2: entorno
  anilloMinKm: 20, anilloFrac: 0.5,                     // ancho del anillo = max(20 km, 0.5·√A)
  extrapolabilidad: { alta: 1.0, media: 0.7, baja: 0.4 },
  c2Cartas: 0.6,                                        // C2 = 60 % cartas del anillo + 40 % datos duros del anillo
  // C3: antecedentes
  tipo: { carta_oficial: 0.9, articulo: 0.8, tesis: 0.6, informe: 0.5, dato_puntual: 0.5, congreso: 0.35, otro: 0.3, manual: 1.0 },
  confianza: { alta: 1.0, media: 0.6 },
  saturacion: 4,                                        // x0 para una hoja de 30'x30' (≈2.860 km²)
  hojaRefKm2: 2860,
  // C4: datos duros (fracción de celdas de 1 cm a la escala del proyecto con al menos un dato).
  // f0 = mediana de esa fracción en 84 cartas GB 1:100.000 publicadas (tools/calibrar.mjs, 2026-12-22;
  // en dataciones, ponderada por método igual que el dato):
  // un área con tanto dato como una carta publicada típica obtiene 1 − e⁻¹ ≈ 0,63 en ese tipo.
  pesoDuros: { geocronologia: 0.45, estructuras: 0.25, fosiles: 0.2, yacimientos: 0.1 },
  f0Duros: { geocronologia: 0.0094, estructuras: 0.025, fosiles: 0.0012, yacimientos: 0.0071 },
  metodo: { 'U-Pb': 1, 'Ar-Ar': 1, 'Re-Os': 0.9, '14C': 0.8, 'K-Ar': 0.7, 'Rb-Sr': 0.6, 'Sm-Nd': 0.6, 'Trazas de fisión': 0.6 },
  metodoOtro: 0.4,
  bonoGeofisica: 0.05,
  // C5: penalización por conflictos (n conflictos → min(1, n/10))
  conflictosSaturan: 10,
  // C6: fracción del área chilena mapeada que es depósito (aluvial, fluvial, gravas neógenas aluviales, salares…).
  // Valor inicial: Mapa Geológico de Chile 1:1.000.000 (tools/depositos_1m.py); el jefe de proyecto lo reemplaza
  // por el que mida en los mapas existentes (ajuste «depositos» = {fraccion, fuente}).
};

/** Rúbrica de un antecedente agregado a mano → calidad 0..1 (la cobertura del área va aparte).
 *  r = {tipo, escalaMapa (0 = sin mapa), anio, georref, descripciones: 'no'|'parcial'|'completa', edades} */
export function calidadRubrica(r, E, P = PARAM) {
  const base = { carta_oficial: 0.9, datos_sig: 0.85, articulo: 0.8, tesis: 0.6, planilla: 0.6, informe: 0.5, congreso: 0.35, otro: 0.3 }[r.tipo] ?? 0.3;
  const mapa = !r.escalaMapa ? 0.6 : factorEscala(Number(r.escalaMapa), E, P);
  const extra = (r.georref ? 0.05 : 0) + ({ completa: 0.1, parcial: 0.05 }[r.descripciones] || 0) + (r.edades ? 0.1 : 0);
  return Math.min(1, (base * mapa + extra) * factorEdad(Number(r.anio), P));
}

export const PESOS_DEFECTO = { c1: 0.30, c2: 0.15, c3: 0.25, c4: 0.30, c5: 0.5, c6: 0.15 };
/** Pesos guardados antes de C6 (perfiles, versiones de referencia) no lo traen: valen 0 y reproducen su IDC. */
export const completarPesos = (w) => (w && typeof w === 'object' ? { ...w, c6: w.c6 ?? 0 } : w);

const factorEdad = (anio, P) => {
  if (!anio) return P.edad[P.edad.length - 1][1];
  for (const [u, f] of P.edad) if (anio >= u) return f;
  return P.edad[P.edad.length - 1][1];
};
const factorEscala = (e, E, P) => (!e || e <= E) ? 1 : Math.pow(E / e, P.expEscala);
const GEN = new Set(['carta', 'cartas', 'hoja', 'hojas', 'geologia', 'geologica', 'region', 'escala', 'mapa', 'area', 'provincia', 'chile']);
const palabras = (t) => new Set((t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().match(/[a-z]{5,}/g)?.filter(w => !GEN.has(w)) || []);
const primerAutor = (a) => (a || '').split(/[,;]/)[0].normalize('NFD').replace(/[^a-zA-Z]/g, '').toLowerCase();

export function calidadCarta(c, E, P = PARAM) {
  return factorEscala(c.escala, E, P) * factorEdad(c.anio, P) * (c.fuente === 'gdb' || c.tieneGdb ? 1 : P.sinGdb);
}

/** Mejor calidad disponible en cada punto, promediada en el área (exacta, con las huellas).
 *  det = [{bbox, q}]: se recorre de mayor a menor calidad y cada carta aporta solo donde no había otra mejor.
 *  Devuelve los trozos [{f: fracción del área, q}] y deja en cada carta su `aporte` real. Hasta la v16 se usaba
 *  1 − Π(1 − cobertura·q), que subestima cartas que se reparten el área y sobrestima las que se superponen. */
export function mejorCalidad(turf, area, det) {
  const total = turf.area(area), trozos = [];
  let resto = area;
  for (const d of [...det].sort((a, b) => b.q - a.q)) {
    d.aporte = 0;
    if (!resto) continue;
    const bp = bboxPoly(turf, d.bbox), a = interArea(turf, resto, bp);
    if (a <= 0) continue;
    trozos.push({ f: a / total, q: d.q }); d.aporte = a / total * d.q;
    resto = turf.difference(turf.featureCollection([resto, bp]));
  }
  return trozos;
}
/** Suma una carta sin huella: cubre una fracción `cov` del área en una posición desconocida, así que se toma el
 *  valor esperado (en cada trozo, la fracción cov mejora solo si la carta es mejor que lo que ya había). */
function sumarSinHuella(trozos, cov, q) {
  const libre = Math.max(0, 1 - trozos.reduce((s, t) => s + t.f, 0));
  const todos = [...trozos, { f: libre, q: 0 }];
  const gana = todos.reduce((s, t) => s + t.f * cov * Math.max(0, q - t.q), 0);
  trozos.length = 0;
  for (const t of todos) if (t.f > 0) {
    if (q > t.q) trozos.push({ f: t.f * cov, q }, { f: t.f * (1 - cov), q: t.q }); else trozos.push(t);
  }
  return gana;
}
const promedio = (trozos) => Math.min(1, trozos.reduce((s, t) => s + t.f * t.q, 0));

function bboxPoly(turf, b) { return turf.bboxPolygon(b); }
const solapanBbox = (p, q) => p[0] <= q[2] && q[0] <= p[2] && p[1] <= q[3] && q[1] <= p[3];
function interArea(turf, a, b) {
  if (!solapanBbox(turf.bbox(a), turf.bbox(b))) return 0;
  const i = turf.intersect(turf.featureCollection([a, b]));
  return i ? turf.area(i) : 0;
}

/** Prepara la geometría del proyecto una vez (área, anillo, grilla). */
/** Recorta una geometría al territorio chileno (frontera y costa del 1:1.000.000). Sin intersección → null. */
export function recortarAChile(turf, f, chile) {
  if (!chile || !f) return f;
  if (!solapanBbox(turf.bbox(f), turf.bbox(chile))) return null;
  const i = turf.intersect(turf.featureCollection([f, chile]));
  return i ? { ...i, properties: f.properties } : null;
}

export function prepararProyecto(turf, feat0, P = PARAM, chile = null) {
  // El proyecto se evalúa solo en su parte continental chilena: las celdas en Bolivia, Argentina o el mar no cuentan.
  const areaTotalM2 = turf.area(feat0);
  const feat = recortarAChile(turf, feat0, chile) || feat0;
  const E = feat.properties.escala;
  const areaM2 = turf.area(feat);
  const anchoKm = Math.max(P.anilloMinKm, P.anilloFrac * Math.sqrt(areaM2 / 1e6));
  const ext = turf.buffer(feat, anchoKm, { units: 'kilometers' });
  const anillo = recortarAChile(turf, turf.difference(turf.featureCollection([ext, feat])), chile);
  const celdaKm = E / 100000;                       // 1 cm a la escala E
  const grilla = grillaCentros(turf, feat, celdaKm);
  const grillaAnillo = anillo ? grillaCentros(turf, anillo, celdaKm) : null;
  return { feat, E, areaM2, areaTotalM2, recortado: !!chile && areaM2 < areaTotalM2 * 0.999, anchoKm, ext, anillo, celdaKm, grilla, grillaAnillo, bbox: turf.bbox(feat) };
}

export function c1Cobertura(turf, pp, cartas, refsCartaOficial, P = PARAM) {
  const det = [];
  for (const c of cartas) {
    const a = interArea(turf, pp.feat, bboxPoly(turf, c.bbox));
    if (a <= 0) continue;
    const cov = a / pp.areaM2, q = calidadCarta(c, pp.E, P);
    if (cov < 0.005) continue;
    det.push({ id: c.informe || c.id, titulo: c.titulo, autor: c.autor, escala: c.escala, anio: c.anio, cobertura: cov, calidad: q, q, bbox: c.bbox });
  }
  const trozos = mejorCalidad(turf, pp.feat, det);
  // Cartas oficiales citadas en referencias ubicadas en el proyecto pero sin huella georreferenciada.
  // No se cuentan si son la misma carta que ya entró por su huella (mismo año ±1 y una palabra
  // distintiva del título en común), ni dos veces la misma cita (1980 y 1981 de la misma hoja).
  const conHuella = det.map(d => ({ anio: d.anio, autor: d.autor, pal: palabras(d.titulo) }));
  const yaCitadas = [];
  for (const r of refsCartaOficial) {
    if (r.huella) continue;                       // su huella está en el inventario: ya entró, o no toca el área
    const pal = palabras(r.titulo);
    const igual = (o) => Math.abs((o.anio || 0) - r.anio) <= 1 && mismoAutor(o.autor, r.autores) && [...pal].some(w => o.pal.has(w));
    if (conHuella.some(igual) || yaCitadas.some(igual)) continue;
    yaCitadas.push({ anio: r.anio, autor: r.autores, pal });
    const q = factorEdad(r.anio, P) * P.sinGdb * P.escalaDesconocida * (P.confianza[r.conf] ?? 0.6);
    det.push({ id: `${r.autores} (${r.anio})`, _id: r._id, titulo: r.titulo, autor: r.autores, anio: r.anio, citada: true, cobertura: P.coberturaCitada, calidad: q,
      aporte: sumarSinHuella(trozos, P.coberturaCitada, q) });
  }
  for (const d of det) { delete d.bbox; delete d.q; }
  return { valor: promedio(trozos), detalle: det.sort((a, b) => b.aporte - a.aporte) };
}

export function c2Entorno(turf, pp, cartas, duros, extrap = 'media', P = PARAM) {
  if (!pp.anillo) return { valor: 0, detalle: [] };
  const aAnillo = turf.area(pp.anillo);
  const centro = turf.centroid(pp.feat);
  const det = [];
  for (const c of cartas) {
    const bp = bboxPoly(turf, c.bbox);
    const a = interArea(turf, pp.anillo, bp);
    if (a <= 0) continue;
    // decaimiento por distancia: del borde del proyecto al centro de la carta, relativo al ancho del anillo
    const dKm = Math.max(0, turf.distance(centro, turf.centroid(bp)) - Math.sqrt(pp.areaM2 / 1e6) / 2);
    const decae = Math.exp(-dKm / (2 * pp.anchoKm));
    const cov = a / aAnillo, q = calidadCarta(c, pp.E, P);
    if (cov < 0.005) continue;
    det.push({ id: c.informe || c.id, titulo: c.titulo, escala: c.escala, anio: c.anio, cobertura: cov, calidad: q, decae, q: q * decae, bbox: c.bbox });
  }
  const cartasV = promedio(mejorCalidad(turf, pp.anillo, det));
  for (const d of det) { delete d.bbox; delete d.q; }
  // datos duros del anillo: en áreas sin carta moderna los datos se acumulan justo en el borde
  const dur = coberturaDuros(turf, pp.grillaAnillo, duros, P);
  const k = P.extrapolabilidad[extrap] ?? P.extrapolabilidad.media;
  const valor = k * (P.c2Cartas * cartasV + (1 - P.c2Cartas) * dur.valor);
  return { valor, cartas: cartasV, duros: dur, extrapolabilidad: extrap, detalle: det.sort((a, b) => b.aporte - a.aporte) };
}

// ---- ¿son la misma obra? (los PDF escaneados traen erratas: «Raczynnski»/«Raczynski», «Pararchitidae»/«Paraparchitidae»)
function distancia(a, b, max) {                   // Levenshtein; corta si supera `max`
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let f = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const g = [i];
    for (let j = 1; j <= b.length; j++) g[j] = Math.min(f[j] + 1, g[j - 1] + 1, f[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    f = g;
  }
  return f[b.length];
}
const parecida = (a, b) => a === b || (Math.min(a.length, b.length) >= 5 && distancia(a, b, 2) <= (Math.min(a.length, b.length) >= 8 ? 2 : 1));
// las cartas del manifest no traen autor: ahí deciden el año y el nombre de la hoja
const mismoAutor = (a, b) => !primerAutor(a) || !primerAutor(b) || parecida(primerAutor(a), primerAutor(b));
const fichas = (t) => [...new Set(textoTopo(t).match(/[a-z]{4,}/g) || [])];
const primeras = (t, n = 12) => fichas(t).filter(w => !GEN.has(w)).slice(0, n);
export function mismaObra(a, b) {
  if (Number(a.anio) !== Number(b.anio)) return false;
  if (!parecida(primerAutor(a.autores), primerAutor(b.autores))) return false;
  if (!a.titulo && !b.titulo) return (a.texto || '') === (b.texto || '');
  if (!a.titulo || !b.titulo) return false;
  if (normTopo(a.titulo) === normTopo(b.titulo)) return true;
  const quitar = new Set([primerAutor(a.autores), primerAutor(b.autores)]);
  let [x, y] = [primeras(a.titulo, 40), primeras(b.titulo, 40)].map(l => l.filter(w => !quitar.has(w)));
  if (x.length > y.length) [x, y] = [y, x];        // un antecedente del equipo trae la cita completa como título
  if (x.length < 2) return false;
  x = x.slice(0, 12);
  return x.filter(w => y.some(v => parecida(w, v))).length / x.length >= 0.8;
}
/** ¿La referencia es una carta que ya contó en C1? Mismo primer autor, año ±1, habla de una hoja o carta y comparte el nombre. */
const HOJA = /\b(hojas?|cartas?|cuadrangulos?)\b/;
export function esCartaDeC1(r, cartasC1) {
  if (!HOJA.test(textoTopo(r.titulo)) || r.tipo === 'tesis') return false;
  const pal = [...palabras(r.titulo)];
  return cartasC1.some(c => Math.abs((c.anio || 0) - r.anio) <= 1 && mismoAutor(c.autor, r.autores)
    && [...palabras(c.titulo)].some(w => pal.some(v => parecida(w, v))));
}

/** refs: referencias ya filtradas al proyecto (precargadas no descartadas + Andean + manuales).
 *  cartasC1: detalle de C1, para no contar dos veces la misma carta. */
export function c3Antecedentes(pp, refs, P = PARAM, cartasC1 = []) {
  const vistos = [];                             // una obra = una vez: manda la evaluada por el equipo; si no, la de mayor aporte
  for (const r of refs) {
    if (r.calidadManual == null && esCartaDeC1(r, cartasC1)) continue;
    const base = r.calidadManual ?? (P.tipo[r.tipo] ?? P.tipo.otro);
    const q = base * (r.calidadManual != null ? 1 : factorEdad(r.anio, P)) * (P.confianza[r.conf] ?? 1) * (r.cobertura ?? 1);
    const i = vistos.findIndex(v => mismaObra(v, r)), nuevo = { ...r, aporte: q };
    if (i < 0) { vistos.push(nuevo); continue; }
    const mandaA = vistos[i].calidadManual != null, mandaB = r.calidadManual != null;
    if (mandaA === mandaB ? q > vistos[i].aporte : mandaB) vistos[i] = nuevo;
  }
  const det = vistos.sort((a, b) => b.aporte - a.aporte);
  const x = det.reduce((s, d) => s + d.aporte, 0);
  const x0 = P.saturacion * Math.sqrt(pp.areaM2 / 1e6 / P.hojaRefKm2);
  return { valor: 1 - Math.exp(-x / x0), suma: x, x0, detalle: det };
}

/** Grilla regular (celdas de `celdaKm` en grados equivalentes a la latitud media) con las celdas
 *  cuyo centro cae dentro del polígono. Mucho más rápida que turf.squareGrid con máscara. */
export function grillaCentros(turf, poly, celdaKm) {
  const [x0, y0, x1, y1] = turf.bbox(poly);
  const lat0 = (y0 + y1) / 2;
  const dx = celdaKm / (111.32 * Math.cos(lat0 * Math.PI / 180)), dy = celdaKm / 110.57;
  const claves = new Set();
  for (let i = 0; x0 + (i + 0.5) * dx <= x1; i++)
    for (let j = 0; y0 + (j + 0.5) * dy <= y1; j++)
      if (turf.booleanPointInPolygon([x0 + (i + 0.5) * dx, y0 + (j + 0.5) * dy], poly)) claves.add(i * 100000 + j);
  return { x0, y0, x1, y1, dx, dy, claves, n: claves.size };
}

/** Cobertura espacial ponderada de los datos duros sobre una grilla (no conteo). */
export function coberturaDuros(turf, g, duros, P = PARAM) {
  if (!g || !g.n) return { valor: 0, detalle: {} };
  const det = {}; let total = 0;
  for (const [tipo, peso] of Object.entries(P.pesoDuros)) {
    const d = duros?.[tipo]; if (!d) continue;
    const jm = d.campos.indexOf('metodo');
    const mejor = new Map();                        // celda → mejor calidad de dato en ella
    let n = 0;
    for (const f of d.filas) {
      const [lon, lat] = f;
      if (lon < g.x0 || lon > g.x1 || lat < g.y0 || lat > g.y1) continue;
      const k = Math.floor((lon - g.x0) / g.dx) * 100000 + Math.floor((lat - g.y0) / g.dy);
      if (!g.claves.has(k)) continue;
      n++;
      const q = jm >= 0 ? (P.metodo[f[jm]] ?? P.metodoOtro) : 1;
      if ((mejor.get(k) ?? 0) < q) mejor.set(k, q);
    }
    const frac = [...mejor.values()].reduce((s, q) => s + q, 0) / g.n;
    const v = 1 - Math.exp(-frac / P.f0Duros[tipo]);
    det[tipo] = { puntos: n, celdasConDato: mejor.size, celdas: g.n, fraccion: frac, valor: v };
    total += peso * v;
  }
  return { valor: total, detalle: det };
}

/** C4: datos duros DENTRO del proyecto (+ bono si toda el área tiene geofísica). */
export function c4Duros(turf, pp, duros, geofisica = false, P = PARAM) {
  const r = coberturaDuros(turf, pp.grilla, duros, P);
  const bono = geofisica ? P.bonoGeofisica : 0;
  return { valor: Math.min(1, r.valor + bono), geofisica: bono, celdaKm: pp.celdaKm, detalle: r.detalle };
}

export function c5Conflictos(nConflictos = 0, P = PARAM) {
  return { valor: Math.min(1, nConflictos / P.conflictosSaturan), n: nConflictos };
}

/** C6 · Facilidad de cartografía: fracción de depósitos (0..1). null = sin dato (no entra en el promedio). */
export function c6Depositos(pid, inv, extra = {}) {
  const m = extra.depositos;
  if (m && Number.isFinite(Number(m.fraccion))) {
    return { valor: Math.min(1, Math.max(0, Number(m.fraccion))), origen: 'equipo', fuente: m.fuente || '' };
  }
  const d = inv.depositos?.proyectos?.[pid];
  if (d && d.fraccion != null) return { valor: d.fraccion, origen: '1M', fuente: inv.depositos.fuente, detalle: d };
  return { valor: null, origen: 'sin dato', fuente: '' };
}

/** Los pesos sirven si C1–C4 son números ≥ 0 con suma positiva, C5 está en [0, 1] y C6 (si viene) es ≥ 0. */
export function pesosValidos(w) {
  if (!w) return false;
  const k = ['c1', 'c2', 'c3', 'c4'];
  if (!k.every(c => Number.isFinite(w[c]) && w[c] >= 0)) return false;
  if (!Number.isFinite(w.c5) || w.c5 < 0 || w.c5 > 1) return false;
  if (w.c6 != null && (!Number.isFinite(w.c6) || w.c6 < 0)) return false;
  return k.reduce((s, c) => s + w[c], 0) > 0;
}

export function idc(comp, w = PESOS_DEFECTO) {
  if (!pesosValidos(w)) throw new RangeError('Pesos inválidos: C1–C4 deben sumar más que cero');
  // C6 entra en el promedio solo si el proyecto tiene el dato; sin él, se promedia C1–C4 como antes.
  const w6 = comp.c6?.valor != null ? (w.c6 ?? 0) : 0;
  const s = w.c1 + w.c2 + w.c3 + w.c4 + w6;
  const base = (w.c1 * comp.c1.valor + w.c2 * comp.c2.valor + w.c3 * comp.c3.valor + w.c4 * comp.c4.valor + w6 * (comp.c6?.valor ?? 0)) / s;
  return base * (1 - w.c5 * comp.c5.valor);
}

/** Robustez: perturba los pesos ±amp (uniforme) n veces; devuelve rango mediano e intervalo 90 %. */
export function montecarlo(comps, w = PESOS_DEFECTO, n = 1000, amp = 0.3, semilla = 1) {
  let s = semilla >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
  const ids = Object.keys(comps);
  const rangos = Object.fromEntries(ids.map(id => [id, []]));
  // Inversiones: en qué fracción de los sorteos cada par queda en orden contrario al de los pesos elegidos
  const v0 = Object.fromEntries(ids.map(id => [id, idc(comps[id], w)]));
  const invierte = Object.fromEntries(ids.map(id => [id, Object.fromEntries(ids.filter(o => o !== id).map(o => [o, 0]))]));
  for (let k = 0; k < n; k++) {
    const wk = Object.fromEntries(Object.entries(w).map(([c, v]) => [c, v * (1 - amp + 2 * amp * rnd())]));
    const vk = Object.fromEntries(ids.map(id => [id, idc(comps[id], wk)]));
    const orden = ids.map(id => [id, vk[id]]).sort((a, b) => b[1] - a[1]);
    orden.forEach(([id], r) => rangos[id].push(r + 1));
    for (const a of ids) for (const b of ids) if (a !== b && v0[a] > v0[b] && vk[a] < vk[b]) { invierte[a][b]++; invierte[b][a]++; }
  }
  const q = (a, p) => { const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(p * b.length))]; };
  return Object.fromEntries(ids.map(id => [id, { mediana: q(rangos[id], 0.5), p05: q(rangos[id], 0.05), p95: q(rangos[id], 0.95),
    inversiones: Object.fromEntries(Object.entries(invierte[id]).filter(([, c]) => c > 0).map(([o, c]) => [o, c / n])) }]));
}

/** Dos vecinos en el orden son «similares» si los sorteos de pesos los invierten en al menos el 5 % de los casos.
 *  (Hasta la v16 bastaba que se cruzaran sus rangos: marcaba pares que no se invertían nunca.) filas: ordenadas, con .mc */
export const UMBRAL_SIMILAR = 0.05;
export function vecinosSimilares(filas) {
  filas.forEach((f, i) => {
    f.similares = [filas[i - 1], filas[i + 1]].filter(Boolean).map(o => ({ id: o.id, nombre: o.nombre, fraccion: f.mc.inversiones?.[o.id] ?? 0 }))
      .filter(o => o.fraccion >= UMBRAL_SIMILAR);
  });
  return filas;
}

// Geofísica disponible solo si el proyecto tiene hojas y TODAS la tienen ([].every() es true: no sirve solo)
export const tieneGeofisica = (feat) => {
  const h = feat.properties.hojas || [];
  return h.length > 0 && h.every(x => x.geofisica);
};

/** Arma los insumos de un proyecto desde el inventario + lo agregado por el equipo, y calcula todo. */
export function evaluarProyecto(turf, feat, inv, extra = {}, P = PARAM) {
  const pp = prepararProyecto(turf, feat, P, inv.chile?.features?.[0] || null);
  const pid = feat.properties.id;
  const descartadas = new Set(extra.descartadas || []);
  // La lista muestra cada obra una vez, así que descartarla descarta también sus otras redacciones (la Hoja Toconao
  // viene citada de cuatro formas: si no, al quitar una entraba la siguiente).
  const fuera = inv.referencias.filter(r => descartadas.has(r.id) && r.titulo);
  const copiaDescartada = (r) => fuera.some(d => mismaObra(d, r)
    || (d.tipo === 'carta_oficial' && r.tipo === 'carta_oficial' && esCartaDeC1(r, [{ anio: d.anio, autor: d.autores, titulo: d.titulo }])));
  const refsP = inv.referencias
    .map((r, i) => ({ ...r, _id: r.id || `r${i}` }))     // id estable desde precargar.py
    .filter(r => r.ubicacion?.[pid] && !descartadas.has(r._id) && !copiaDescartada(r))
    .map(r => ({ ...r, conf: r.ubicacion[pid] }));
  // Andean Geology: los que tocan el proyecto, con la fracción de su huella que cae dentro
  const andean = [];
  inv.andean.forEach((a, i) => {
    const id = a.id || `a${i}`; if (descartadas.has(id)) return;
    const g = { type: 'Feature', properties: {}, geometry: a.geom };
    let cob = 0;
    if (a.geom.type === 'Point') cob = turf.booleanPointInPolygon(g, pp.feat) ? 1 : 0;
    // un artículo regional que cubre el proyecto aporta según la fracción de SU huella que cae dentro
    else { const ar = turf.area(g); cob = ar > 0 ? Math.min(1, interArea(turf, pp.feat, g) / ar) : 0; }
    if (cob > 0.05) andean.push({ ...a, _id: id, tipo: 'articulo', conf: a.confianza === 'alta' ? 'alta' : 'media', cobertura: cob });
  });
  // La rúbrica se recalcula con la escala vigente del proyecto (antes quedaba fija la del día en que se agregó)
  const manuales = (extra.manuales || []).map(m => ({ ...m, tipo: m.tipo || 'manual', conf: 'alta',
    ...(m.tipoOriginal ? { calidadManual: calidadRubrica({ ...m, tipo: m.tipoOriginal }, pp.E, P) } : {}) }));
  const refsCarta = refsP.filter(r => r.tipo === 'carta_oficial');
  const otras = [...refsP.filter(r => r.tipo !== 'carta_oficial'), ...andean, ...manuales];
  const c1 = c1Cobertura(turf, pp, inv.cartas, refsCarta, P);
  const comp = {
    c1,
    c2: c2Entorno(turf, pp, inv.cartas, inv.duros, extra.extrapolabilidad || 'media', P),
    c3: c3Antecedentes(pp, otras, P, c1.detalle),
    c4: c4Duros(turf, pp, inv.duros, extra.geofisica ?? tieneGeofisica(feat), P),
    c5: c5Conflictos(extra.conflictos || 0, P),
    c6: c6Depositos(pid, inv, extra),
  };
  return { id: pid, nombre: feat.properties.nombre, escala: pp.E, areaKm2: pp.areaM2 / 1e6, areaTotalKm2: pp.areaTotalM2 / 1e6, recortado: pp.recortado, anilloKm: pp.anchoKm, comp };
}

// ------------------------------------------------------------------ evidencia y cifras del inventario
/** Igual que norm() de tools/precargar.py: sin tildes, minúsculas, espacios simples. */
export const normTopo = (s) => String(s ?? '').normalize('NFD').replace(/[^\x00-\x7f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
/** Igual que texto_topo() de precargar.py: la puntuación cuenta como espacio («Volcán Láscar, Chile» nombra Láscar). */
export const textoTopo = (s) => ` ${normTopo(s).replace(/[^a-z0-9]+/g, ' ').trim()} `;
/** Topónimos del proyecto que nombra el título (la misma regla que usa precargar.py para ubicar la referencia). */
export function toponimosEn(r, claves = []) {
  if (r.tipo === 'dato_puntual') return [];       // sin título: su texto es el autor, no un lugar
  const t = textoTopo(r.titulo || r.texto);
  return claves.filter(k => t.includes(` ${k} `));
}
/** Cifras de la metodología, siempre calculadas del inventario publicado (auditoría A4). */
export function cifrasInventario(inv) {
  return {
    generado: inv.generado.slice(0, 10),
    proyectos: Object.keys(inv.toponimos || {}).length,
    cartas: inv.cartas.length,
    cartasConReferencias: new Set(inv.referencias.flatMap(r => r.citada_en || [])).size,
    referencias: inv.referencias.length,
    referenciasUbicadas: inv.referencias.filter(r => Object.keys(r.ubicacion || {}).length).length,
    andean: inv.andean.length,
  };
}
