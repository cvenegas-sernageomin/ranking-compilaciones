// Pruebas que PUEDEN fallar: cada una compara contra un resultado esperado por diseño,
// no contra lo que el propio código devuelve.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as turf from '@turf/turf';
import { evaluarProyecto, c3Antecedentes, prepararProyecto, idc, montecarlo, pesosValidos, toponimosEn, cifrasInventario, PESOS_DEFECTO, completarPesos } from '../app/idc.js';

const hoja = (w, s, id = 'p', escala = 100000) =>
  ({ ...turf.bboxPolygon([w, s, w + 0.5, s + 0.5]), properties: { id, nombre: id, escala, hojas: [] } });
const vacio = { cartas: [], referencias: [], andean: [], duros: {} };
const grilla = (b, paso) => { const f = []; for (let x = b[0] + paso / 2; x < b[2]; x += paso) for (let y = b[1] + paso / 2; y < b[3]; y += paso) f.push([x, y, 'U-Pb']); return f; };

test('área sin nada → IDC 0', () => {
  const r = evaluarProyecto(turf, hoja(-69, -22), vacio);
  assert.equal(idc(r.comp), 0);
});

test('carta oficial 1:100.000 moderna con GDB que cubre todo → C1 = 1', () => {
  const inv = { ...vacio, cartas: [{ id: 'x', bbox: [-69.1, -22.1, -68.4, -21.4], escala: 100000, anio: 2015, fuente: 'gdb' }] };
  const r = evaluarProyecto(turf, hoja(-69, -22), inv);
  assert.ok(Math.abs(r.comp.c1.valor - 1) < 0.01, r.comp.c1.valor);
});

test('la misma carta 1:250.000 vale menos para un proyecto 1:100.000 que para uno 1:250.000', () => {
  const inv = { ...vacio, cartas: [{ id: 'x', bbox: [-69.1, -22.1, -68.4, -21.4], escala: 250000, anio: 1980, fuente: 'manifest' }] };
  const a = evaluarProyecto(turf, hoja(-69, -22, 'a', 100000), inv).comp.c1.valor;
  const b = evaluarProyecto(turf, hoja(-69, -22, 'b', 250000), inv).comp.c1.valor;
  assert.ok(a < b * 0.7, `${a} vs ${b}`);
});

test('30 trabajos malos NO ganan a 3 buenos', () => {
  const pp = prepararProyecto(turf, hoja(-69, -22));
  const malos = Array.from({ length: 30 }, (_, i) => ({ autores: `Autor${i}`, anio: 1960, tipo: 'congreso', conf: 'media' }));
  const buenos = [0, 1, 2].map(i => ({ autores: `Bueno${i}`, anio: 2015, tipo: 'manual', calidadManual: 0.9 + i * 0.03, conf: 'alta' }));
  // 30 × 0.35 × 0.7 × 0.6 ≈ 4.4 vs 3 × ~0.93 ≈ 2.8: por cantidad los malos ganarían. Lo que se exige:
  // los malos no pueden superar en más de 25 % a los buenos pese a ser 10 veces más.
  const m = c3Antecedentes(pp, malos).valor, b = c3Antecedentes(pp, buenos).valor;
  assert.ok(m < b * 1.25, `malos ${m.toFixed(3)} buenos ${b.toFixed(3)}`);
});

test('el mismo trabajo citado dos veces cuenta una sola vez', () => {
  const pp = prepararProyecto(turf, hoja(-69, -22));
  const r = { autores: 'Silva, L.', anio: 1977, titulo: 'Hojas Pisagua y Zapiga', tipo: 'articulo', conf: 'alta' };
  assert.equal(c3Antecedentes(pp, [r, { ...r }]).valor, c3Antecedentes(pp, [r]).valor);
});

test('datos duros: 100 dataciones en un solo punto valen menos que 20 bien repartidas', () => {
  const f = hoja(-69, -22);
  const juntas = { geocronologia: { campos: ['lon', 'lat', 'metodo'], filas: Array.from({ length: 100 }, () => [-68.75, -21.75, 'U-Pb']) } };
  const repartidas = { geocronologia: { campos: ['lon', 'lat', 'metodo'], filas: grilla([-69, -22, -68.5, -21.5], 0.11).slice(0, 20) } };
  const a = evaluarProyecto(turf, f, { ...vacio, duros: juntas }).comp.c4.valor;
  const b = evaluarProyecto(turf, f, { ...vacio, duros: repartidas }).comp.c4.valor;
  assert.ok(b > 5 * a, `juntas ${a} repartidas ${b}`);
});

test('datos duros normalizan por escala: la misma densidad cubre más a 1:250.000', () => {
  const duros = { geocronologia: { campos: ['lon', 'lat', 'metodo'], filas: grilla([-69, -22, -68.5, -21.5], 0.03) } };
  const a = evaluarProyecto(turf, hoja(-69, -22, 'a', 100000), { ...vacio, duros }).comp.c4.valor;
  const b = evaluarProyecto(turf, hoja(-69, -22, 'b', 250000), { ...vacio, duros }).comp.c4.valor;
  assert.ok(b > a, `${a} vs ${b}`);
});

test('Monte Carlo: un proyecto claramente superior es 1.º siempre; dos casi iguales se cruzan', () => {
  const c = (v) => ({ c1: { valor: v }, c2: { valor: v }, c3: { valor: v }, c4: { valor: v }, c5: { valor: 0 } });
  const mix = (a, b) => ({ c1: { valor: a }, c2: { valor: b }, c3: { valor: a }, c4: { valor: b }, c5: { valor: 0 } });
  const r = montecarlo({ top: c(0.9), x: mix(0.40, 0.42), y: mix(0.42, 0.40) }, PESOS_DEFECTO, 500);
  assert.equal(r.top.p95, 1);
  assert.ok(r.x.p05 === 2 && r.x.p95 === 3, JSON.stringify(r.x));
});

test('inventario real: Ollagüe (cubierta por la Hoja Ollagüe 1:250.000) tiene C1 > 0 y La Pacana más antecedentes que Michilla', () => {
  const inv = JSON.parse(readFileSync(new URL('../app/datos/inventario.json', import.meta.url)));
  const P = JSON.parse(readFileSync(new URL('../datos/proyectos.geojson', import.meta.url))).features;
  const ev = Object.fromEntries(P.map(f => [f.properties.id, evaluarProyecto(turf, f, inv)]));
  assert.ok(ev.ollague.comp.c1.detalle.some(d => d.id === 'CGCH-40'));
  assert.ok(ev['la-pacana'].comp.c3.suma > ev.michilla.comp.c3.suma);
});

test('pesos C1–C4 todos en cero → error explícito, nunca NaN (auditoría A1)', () => {
  const c = { c1: { valor: 0.5 }, c2: { valor: 0.2 }, c3: { valor: 0.7 }, c4: { valor: 0.1 }, c5: { valor: 0 } };
  const cero = { c1: 0, c2: 0, c3: 0, c4: 0, c5: 0.5 };
  assert.equal(pesosValidos(cero), false);
  assert.throws(() => idc(c, cero), RangeError);
  assert.throws(() => montecarlo({ a: c, b: c }, cero, 10), RangeError);
  // con un solo peso positivo el IDC es exactamente ese componente
  assert.equal(idc(c, { ...cero, c3: 0.01, c5: 0 }), 0.7);
  assert.equal(pesosValidos({ ...PESOS_DEFECTO, c2: -0.1 }), false);
  assert.equal(pesosValidos({ ...PESOS_DEFECTO, c5: 1.5 }), false);
  assert.equal(pesosValidos({ ...PESOS_DEFECTO, c4: NaN }), false);
  assert.equal(pesosValidos(PESOS_DEFECTO), true);
});

test('Monte Carlo: inversiones por par (auditoría A6): el claro ganador nunca se invierte; los casi iguales sí, simétrico', () => {
  const c = (v) => ({ c1: { valor: v }, c2: { valor: v }, c3: { valor: v }, c4: { valor: v }, c5: { valor: 0 } });
  const mix = (a, b) => ({ c1: { valor: a }, c2: { valor: b }, c3: { valor: a }, c4: { valor: b }, c5: { valor: 0 } });
  const r = montecarlo({ top: c(0.9), x: mix(0.40, 0.42), y: mix(0.42, 0.40) }, PESOS_DEFECTO, 500);
  assert.deepEqual(r.top.inversiones, {});
  assert.ok(r.x.inversiones.y > 0.05 && r.x.inversiones.y < 0.95, JSON.stringify(r.x));
  assert.equal(r.x.inversiones.y, r.y.inversiones.x);
});

const invReal = () => JSON.parse(readFileSync(new URL('../app/datos/inventario.json', import.meta.url)));

test('ubicación «media» = exactamente un topónimo del título (misma regla que precargar.py, contada de nuevo en JS)', () => {
  const inv = invReal();
  let n = 0;
  for (const r of inv.referencias) for (const [pid, conf] of Object.entries(r.ubicacion || {})) {
    const tp = toponimosEn(r, inv.toponimos[pid]);
    if (conf === 'media') { assert.equal(tp.length, 1, `${r.id} ${pid}: ${tp}`); n++; }
  }
  assert.ok(n > 50, `solo ${n} referencias «media»`);
});

test('las cifras escritas en metodologia.html coinciden con el inventario publicado (auditoría A4)', () => {
  const html = readFileSync(new URL('../app/metodologia.html', import.meta.url), 'utf8');
  const c = cifrasInventario(invReal());
  const spans = [...html.matchAll(/data-cifra="(\w+)">([^<]*)</g)];
  assert.ok(spans.length >= 5);
  for (const [, k, txt] of spans) {
    assert.ok(k in c, `cifra desconocida ${k}`);
    const esperado = typeof c[k] === 'number' ? c[k].toLocaleString('es-CL') : c[k];
    assert.equal(txt, esperado, `${k}: el texto dice ${txt}, el inventario ${esperado}`);
  }
  // y no quedan las cifras viejas fijas
  assert.ok(!/193 cartas|102 referencias|2\.757/.test(html));
});

// ------------------------------------------------------------------ C6 · depósitos
const conDatos = { cartas: [{ id: 'x', bbox: [-69.1, -22.1, -68.4, -21.4], escala: 250000, anio: 1985, fuente: 'gdb' }], referencias: [], andean: [], duros: {} };
const dep = (f) => ({ fuente: 'prueba', proyectos: { p: { fraccion: f } } });

test('C6: con el mismo material, el proyecto con más depósito queda más alto; con peso 0 empatan', () => {
  const a = evaluarProyecto(turf, hoja(-69, -22), { ...conDatos, depositos: dep(0.8) });
  const b = evaluarProyecto(turf, hoja(-69, -22), { ...conDatos, depositos: dep(0.1) });
  assert.ok(idc(a.comp) > idc(b.comp), `${idc(a.comp)} vs ${idc(b.comp)}`);
  const w0 = { ...PESOS_DEFECTO, c6: 0 };
  assert.equal(idc(a.comp, w0), idc(b.comp, w0));
});

test('C6: sin dato no entra en el promedio (mismo IDC que la fórmula de C1–C4, calculada aparte)', () => {
  const r = evaluarProyecto(turf, hoja(-69, -22), conDatos);
  assert.equal(r.comp.c6.valor, null);
  const { c1, c2, c3, c4 } = PESOS_DEFECTO, k = r.comp;
  const esperado = (c1 * k.c1.valor + c2 * k.c2.valor + c3 * k.c3.valor + c4 * k.c4.valor) / (c1 + c2 + c3 + c4);
  assert.ok(Math.abs(idc(r.comp) - esperado) < 1e-12);
  assert.ok(esperado > 0);
});

test('C6: pesos guardados antes de C6 reproducen su IDC; el valor del equipo reemplaza al del 1:1.000.000', () => {
  const viejos = { c1: 0.3, c2: 0.15, c3: 0.25, c4: 0.3, c5: 0.5 };
  const r = evaluarProyecto(turf, hoja(-69, -22), { ...conDatos, depositos: dep(0.9) });
  const k = r.comp, s = 0.3 + 0.15 + 0.25 + 0.3;
  const antes = (0.3 * k.c1.valor + 0.15 * k.c2.valor + 0.25 * k.c3.valor + 0.3 * k.c4.valor) / s;
  assert.ok(Math.abs(idc(k, completarPesos(viejos)) - antes) < 1e-12);
  const e = evaluarProyecto(turf, hoja(-69, -22), { ...conDatos, depositos: dep(0.9) }, { depositos: { fraccion: 0.2, fuente: 'mapa medido' } });
  assert.equal(e.comp.c6.valor, 0.2); assert.equal(e.comp.c6.origen, 'equipo');
  assert.equal(pesosValidos({ ...PESOS_DEFECTO, c6: -0.1 }), false);
});

// ------------------------------------------------------------------ frontera (recorte a Chile)
test('frontera: con la mitad del área fuera de Chile, C4 se mide solo en la parte chilena', () => {
  // proyecto de 0,5° × 0,5°; «Chile» = mitad oeste; datos repartidos solo en la mitad oeste
  const chile = { type: 'FeatureCollection', features: [turf.bboxPolygon([-70, -23, -68.75, -21])] };
  const duros = { geocronologia: { campos: ['lon', 'lat', 'metodo'], filas: grilla([-69, -22, -68.75, -21.5], 0.02) } };
  const sin = evaluarProyecto(turf, hoja(-69, -22), { ...vacio, duros });
  const con = evaluarProyecto(turf, hoja(-69, -22), { ...vacio, duros, chile });
  const soloOeste = evaluarProyecto(turf, { ...turf.bboxPolygon([-69, -22, -68.75, -21.5]), properties: { id: 'p', nombre: 'p', escala: 100000, hojas: [] } }, { ...vacio, duros });
  assert.ok(Math.abs(con.areaKm2 - sin.areaKm2 / 2) < sin.areaKm2 * 0.01, `${con.areaKm2} vs ${sin.areaKm2}`);
  assert.ok(con.recortado && !sin.recortado);
  assert.ok(con.comp.c4.valor > sin.comp.c4.valor, `${con.comp.c4.valor} ≤ ${sin.comp.c4.valor}`);
  assert.ok(Math.abs(con.comp.c4.valor - soloOeste.comp.c4.valor) < 0.02, `${con.comp.c4.valor} vs ${soloOeste.comp.c4.valor}`);
});

test('frontera: el límite del 1:1.000.000 deja dentro las localidades chilenas y fuera Bolivia, Argentina y el mar', () => {
  const ch = JSON.parse(readFileSync(new URL('../app/datos/chile_norte.geojson', import.meta.url))).features[0];
  const dentro = [[-68.93, -22.46], [-70.14, -20.22], [-68.20, -22.91], [-68.255, -21.224], [-70.40, -23.65]];
  const fuera = [[-66.82, -20.46], [-67.78, -22.20], [-67.82, -22.79], [-66.37, -23.40], [-70.40, -22.10], [-70.35, -19.60]];
  for (const p of dentro) assert.ok(turf.booleanPointInPolygon(turf.point(p), ch), `debería estar dentro: ${p}`);
  for (const p of fuera) assert.ok(!turf.booleanPointInPolygon(turf.point(p), ch), `debería estar fuera: ${p}`);
});
