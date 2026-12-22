// Pruebas que PUEDEN fallar: cada una compara contra un resultado esperado por diseño,
// no contra lo que el propio código devuelve.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as turf from '@turf/turf';
import { evaluarProyecto, c3Antecedentes, prepararProyecto, idc, montecarlo, pesosValidos, toponimosEn, cifrasInventario, PESOS_DEFECTO, completarPesos, PARAM, vecinosSimilares } from '../app/idc.js';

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

const distinto = (i) => ['Alfaro', 'Bustos', 'Cornejo', 'Donoso', 'Espinoza', 'Fuentes', 'Godoy', 'Hervas', 'Iriarte', 'Jaque', 'Klohn'][i % 11] + ['ab', 'elti', 'orsund', 'uvignez'][Math.floor(i / 11) % 4];
test('rendimiento decreciente: 30 trabajos malos no llegan a 1,4 veces 3 buenos', () => {
  const pp = prepararProyecto(turf, hoja(-69, -22));
  const malos = Array.from({ length: 30 }, (_, i) => ({ autores: distinto(i), anio: 1960, tipo: 'congreso', conf: 'media' }));
  const buenos = [0, 1, 2].map(i => ({ autores: distinto(100 + i), anio: 2015, tipo: 'manual', calidadManual: 0.9 + i * 0.03, conf: 'alta' }));
  assert.equal(c3Antecedentes(pp, malos).detalle.length, 30);   // hasta la v16 el motor los fundía en uno y la prueba no probaba nada
  assert.equal(c3Antecedentes(pp, buenos).detalle.length, 3);
  // 30 × 0.35 × 0.7 × 0.6 ≈ 4.4 vs 3 × ~0.93 ≈ 2.8: por cantidad los malos ganarían por 1,58. Lo que se exige:
  // que el rendimiento decreciente lo baje a menos de 1,4 pese a ser 10 veces más.
  const m = c3Antecedentes(pp, malos).valor, b = c3Antecedentes(pp, buenos).valor;
  assert.ok(m < b * 1.4, `malos ${m.toFixed(3)} buenos ${b.toFixed(3)}`);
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

// ------------------------------------------------------------------ auditoría del 2026-12-22 (v17)
const carta = (bbox, extra = {}) => ({ id: bbox.join(), informe: bbox.join(), titulo: 'x', bbox, escala: 100000, anio: 2015, fuente: 'lamina', ...extra });   // q = 0,9
const c1De = (cartas, refs = []) => evaluarProyecto(turf, hoja(-69, -22), { ...vacio, cartas, referencias: refs }).comp.c1;

test('C1: cuatro hojas de calidad 0,9 que se reparten el área dan 0,9 (no 0,70)', () => {
  const q = [[-69, -22], [-68.75, -22], [-69, -21.75], [-68.75, -21.75]].map(([w, s]) => carta([w, s, w + 0.25, s + 0.25]));
  assert.ok(Math.abs(c1De(q).valor - 0.9) < 0.002, c1De(q).valor);
});

test('C1: tres cartas sobre la misma mitad valen lo que la mejor; una peor debajo no suma', () => {
  const m = [-69, -22, -68.75, -21.5];
  assert.ok(Math.abs(c1De([carta(m), carta(m), carta(m, { anio: 1970 })]).valor - 0.45) < 0.002);
  // mitad con 0,9 y todo con una antigua (0,63): 0,45 + 0,5·0,63
  assert.ok(Math.abs(c1De([carta(m), carta([-69, -22, -68.5, -21.5], { anio: 1970 })]).valor - (0.45 + 0.315)) < 0.002);
});

test('C1: una carta citada sin huella suma su valor esperado, y nada si su huella está en el inventario', () => {
  const r = { id: 'r1', autores: 'Silva, L.', anio: 2005, titulo: 'Hoja Inventada', tipo: 'carta_oficial', ubicacion: { p: 'alta' } };
  const q = 0.9 * 0.8;
  assert.ok(Math.abs(c1De([], [r]).valor - 0.3 * q) < 1e-9);
  assert.ok(Math.abs(c1De([carta([-69, -22, -68.75, -21.5])], [r]).valor - (0.45 + 0.5 * 0.3 * q)) < 0.002);   // solo mejora la mitad vacía
  assert.equal(c1De([], [{ ...r, huella: 'GB-1' }]).valor, 0);
});

test('C3: la misma obra con erratas cuenta una vez; obras distintas del mismo autor y año, dos', () => {
  const pp = prepararProyecto(turf, hoja(-69, -22)), n = (...x) => c3Antecedentes(pp, x.map(r => ({ tipo: 'tesis', conf: 'media', ...r }))).detalle.length;
  assert.equal(n({ autores: 'Raczynnski, A.', anio: 1963, titulo: 'Geología del distrito minero de Tuina' }, { autores: 'Raczynski, A', anio: 1963, titulo: 'Geología del distrito minero de Tuina' }), 1);
  assert.equal(n({ autores: 'Osorio, R.; Rivano, S', anio: 1985, titulo: 'Pararchitidae (Ostracoda) del Paleozoico Superior en la Formación Pular' },
    { autores: 'Osorio, R.', anio: 1985, titulo: 'Paraparchitidae (Ostracoda) del Paleozoico superior en la Formación Pular (Harrington, 1961)' }), 1);
  assert.equal(n({ autores: 'Matthews, S.J.', anio: 1997, titulo: 'The 1984 to 1996 cyclic activity of Láscar Volcano' }, { autores: 'Matthews, S.J.', anio: 1997, titulo: 'Erosion by pyroclastic flows on Láscar Volcano' }), 2);
  assert.equal(n({ autores: 'Baker', anio: 1977, titulo: 'Geochronology of North Chile' }, { autores: 'Francis', anio: 1977, titulo: 'Geochronology of North Chile' }), 2);
});

test('C3: lo que evaluó el equipo reemplaza a la misma referencia precargada, aunque valga menos', () => {
  const pp = prepararProyecto(turf, hoja(-69, -22));
  const pre = { _id: 'r1', autores: 'Francis, P.W.', anio: 1985, titulo: 'Catastrophic debris avalanche deposit of Socompa volcano', tipo: 'articulo', conf: 'alta' };
  const eq = { _id: 'm1', autores: 'Francis, P.W.', anio: 1985, titulo: 'Francis, P.W. (1985). Catastrophic debris avalanche deposit of Socompa volcano, northern Chile. Nature', calidadManual: 0.5, cobertura: 0.2, tipo: 'manual', conf: 'alta' };
  for (const o of [[pre, eq], [eq, pre]]) { const d = c3Antecedentes(pp, o).detalle; assert.deepEqual(d.map(x => x._id), ['m1']); }
});

test('rúbrica del equipo: se recalcula con la escala vigente del proyecto', () => {
  const m = { _id: 'm', cita: 'x', autores: 'Pérez', titulo: 'Mapa', anio: 2010, tipo: 'manual', tipoOriginal: 'tesis', escalaMapa: 250000, calidadManual: 0.99 };
  const c = (E) => evaluarProyecto(turf, hoja(-69, -22, 'p', E), vacio, { manuales: [m] }).comp.c3.suma;
  assert.ok(Math.abs(c(250000) - 0.6) < 1e-9);
  assert.ok(Math.abs(c(100000) - 0.6 * 0.4 ** 0.7) < 1e-9);
});

test('inventario: ninguna hoja de país vecino ni informe inédito cuenta como carta oficial; la coma no esconde un topónimo', () => {
  const inv = invReal(), ub = inv.referencias.filter(r => Object.keys(r.ubicacion).length);
  for (const r of ub.filter(x => x.tipo === 'carta_oficial')) assert.ok(!/bolivia|argentin/i.test(r.texto.slice(0, 200)) && !/^informe/i.test(r.titulo), r.texto.slice(0, 120));
  const en = (re, pid) => ub.filter(r => re.test(`${r.autores} ${r.titulo}`) && r.ubicacion[pid]).length;
  assert.ok(en(/Vergara.*Ujina/, 'copaquire-ujina-ex-collahuasi-1') >= 1);
  assert.ok(en(/Gardeweg.*19-20 Abril/, 'la-pacana') === 1);
  assert.equal(en(/Hudson and Lautaro/, 'caleta-lautaro-quillagua'), 0);
  assert.equal(en(/California/i, 'michilla'), 0);
});

test('«similar» exige inversiones reales, no solo rangos que se tocan', () => {
  const f = (id, inv) => ({ id, nombre: id, mc: { p05: 3, p95: 5, inversiones: inv } });
  const r = vecinosSimilares([f('a', { b: 0.3 }), f('b', { a: 0.3, c: 0.01 }), f('c', { b: 0.01 })]);
  assert.deepEqual(r.map(x => x.similares.map(s => s.id)), [['b'], ['a'], []]);
});

const conFuentes = existsSync(new URL('../../Geo_Repo_Maule_Sernageomin/datos/geocronologia.json', import.meta.url));
test('f0 de C4 coincide con lo que da la calibración', { skip: !conFuentes && 'sin el repositorio del visor' }, () => {
  const sal = execFileSync(process.execPath, ['tools/calibrar.mjs'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  for (const [t, f0] of Object.entries(PARAM.f0Duros)) assert.equal(Number(sal.match(new RegExp(`${t}.*mediana ([\\d.]+)`))[1]), f0, t);
});

test('descartar una obra descarta sus otras redacciones, y no otras obras', () => {
  const r = (id, titulo, anio = 1982, tipo = 'carta_oficial') => ({ id, autores: 'Ramírez, C.F.', anio, titulo, tipo, ubicacion: { p: 'media' } });
  const inv = { ...vacio, referencias: [r('a', 'Hoja Toconao'), r('b', 'Geología de la Hoja Toconao, Región de Antofagasta'), r('c', 'Hoja Zapaleri', 1985)] };
  const c1 = (d) => evaluarProyecto(turf, hoja(-69, -22), inv, { descartadas: d }).comp.c1;
  assert.equal(c1([]).detalle.length, 2);
  assert.deepEqual(c1(['a']).detalle.map(x => x._id), ['c']);
});
