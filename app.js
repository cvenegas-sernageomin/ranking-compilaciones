import { idc, montecarlo, pesosValidos, vecinosSimilares, toponimosEn, PESOS_DEFECTO, PARAM, calidadRubrica, completarPesos } from './idc.js';
import * as A from './almacen.js';
import { leerArchivo } from './kmz.js';

const APP_VER = 'v17';
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const f2 = (x) => (x ?? 0).toFixed(2);
const pct = (x) => `${Math.round((x ?? 0) * 100)} %`;
const escTxt = (e) => e ? `1:${Number(e).toLocaleString('es-CL')}` : '¿escala?';
const NOMBRE_C = { c1: 'C1 Cobertura oficial interna', c2: 'C2 Entorno extrapolable', c3: 'C3 Antecedentes previos', c4: 'C4 Datos puntuales', c5: 'C5 Conflictos (penaliza)', c6: 'C6 Facilidad (depósitos)' };
const COLOR_C = { c1: 'var(--c1)', c2: 'var(--c2)', c3: 'var(--c3)', c4: 'var(--c4)', c6: 'var(--c6)' };
const TIPO_TXT = { carta_oficial: 'carta oficial', articulo: 'artículo', tesis: 'tesis', informe: 'informe', congreso: 'congreso', dato_puntual: 'dato puntual', datos_sig: 'datos SIG', planilla: 'planilla', otro: 'otro', manual: 'manual' };

let inv = null, base = [], evals = {}, pesos = { ...PESOS_DEFECTO }, seleccion = null;
const pendientes = new Map();
const calc = new Worker(`calc.js?v=${APP_VER}`);   // con versión: si no, el navegador usa un calc.js viejo de su caché

// ------------------------------------------------------------------ carga
async function iniciar() {
  const [i, p, d, ch] = await Promise.all([fetch('datos/inventario.json').then(r => r.json()), fetch('datos/proyectos.geojson').then(r => r.json()),
    fetch('datos/depositos.json').then(r => r.json()).catch(() => null),     // C6: fracción de depósitos del 1:1M
    fetch('datos/chile_norte.geojson').then(r => r.json())]);                 // frontera y costa: se evalúa solo en Chile
  inv = { ...i, depositos: d, chile: ch }; base = p.features;
  calc.postMessage({ tipo: 'inventario', inv });
  const c = A.conf(); $('#cfg-autor').value = c.autor; $('#cfg-equipo').value = c.equipo;
  infoInventario();
  pestanas(); pesosUI(); ayudaUI(); instalarUI();
  mostrar('mapa');   // primera pestaña: el mapa (Leaflet necesita el contenedor visible)
  recalcular();      // con la última copia guardada; el servidor puede tardar o no responder
  conectar(false);
  if (!leerLS('rankcomp.ayuda-vista')) abrirAyuda();
}

function proyectos() {
  const subidos = A.actual().proyectos.map(p => p.feature);
  const ids = new Set(subidos.map(f => f.properties.id));
  return [...base.filter(f => !ids.has(f.properties.id)), ...subidos].map(f => {
    const ex = A.extraDe(f.properties.id);
    return ex.escala ? { ...f, properties: { ...f.properties, escala: Number(ex.escala) } } : f;
  });
}

// ------------------------------------------------------------------ cálculo
function recalcular() {
  const ps = proyectos();
  const vivos = new Set(ps.map(f => f.properties.id));
  for (const k of Object.keys(evals)) if (!vivos.has(k)) delete evals[k];
  let n = 0;
  for (const f of ps) {
    const pid = f.properties.id, extra = A.extraDe(pid);
    const clave = JSON.stringify([f.properties.escala, f.geometry, f.properties.hojas, extra]);
    if (evals[pid]?.clave === clave || pendientes.get(pid) === clave) continue;
    pendientes.set(pid, clave); n++;
    calc.postMessage({ tipo: 'evaluar', pid, feature: f, extra, clave });
  }
  estadoCalc();
  pintar();
}
calc.onmessage = (e) => {
  const m = e.data;
  if (m.tipo === 'evaluado') {
    if (pendientes.get(m.pid) === m.clave) pendientes.delete(m.pid);
    evals[m.pid] = { ...m.r, clave: m.clave };
    estadoCalc(); pintar();
  } else if (m.tipo === 'error') {
    pendientes.delete(m.pid); console.error(m.mensaje); $('#estado-calculo').textContent = `Error al evaluar ${m.pid}: ${m.mensaje.split('\n')[0]}`;
  }
};
function estadoCalc() {
  $('#estado-calculo').textContent = pendientes.size ? `Calculando ${pendientes.size} proyecto(s)…` : `Calculado. Inventario del ${inv.generado.slice(0, 10)}.`;
}

function ranking() {
  const ids = Object.keys(evals);
  const comps = Object.fromEntries(ids.map(id => [id, evals[id].comp]));
  const mc = ids.length > 1 ? montecarlo(comps, pesos, 1000) : Object.fromEntries(ids.map(id => [id, { mediana: 1, p05: 1, p95: 1 }]));
  const filas = ids.map(id => ({ ...evals[id], v: idc(evals[id].comp, pesos), mc: mc[id] })).sort((a, b) => b.v - a.v);
  filas.forEach((f, i) => {
    f.puesto = i + 1;
  });
  vecinosSimilares(filas);
  return filas;
}

// ------------------------------------------------------------------ vistas
let vistaActual = 'mapa';
function pestanas() {
  $('#pestanas').onclick = (e) => { const v = e.target.dataset?.v; if (v) mostrar(v); };
}
function mostrar(v) {
  vistaActual = v;
  document.querySelectorAll('#pestanas button').forEach(b => b.classList.toggle('activo', b.dataset.v === v));
  document.querySelectorAll('.vista').forEach(s => s.classList.toggle('activa', s.id === `v-${v}`));
  if (v === 'mapa') { mapaUI(); setTimeout(() => mapa.invalidateSize(), 50); }
  pintar();
}
function pintar() {
  if (!inv) return;
  if (vistaActual === 'ranking') pintarRanking();
  if (vistaActual === 'mapa') pintarMapa();
  if (vistaActual === 'proyecto') pintarFicha();
  if (vistaActual === 'bitacora') pintarBitacora();
  if (vistaActual === 'ajustes') pintarAccesos();
}

function barra(v, color) { return `<div class="barra" title="${f2(v)}"><i style="width:${Math.round(v * 100)}%;background:${color}"></i></div>`; }

function pintarRanking() {
  const filas = ranking();
  $('#t-ranking tbody').innerHTML = filas.map(f => `
    <tr class="fila" data-pid="${esc(f.id)}">
      <td class="num">${f.puesto}</td>
      <td><b>${esc(f.nombre)}</b><div class="suave">${Math.round(f.areaKm2).toLocaleString('es-CL')} km²</div></td>
      <td class="ocultar-movil">${escTxt(f.escala)}</td>
      ${['c1', 'c2', 'c3', 'c4'].map(c => `<td>${barra(f.comp[c].valor, COLOR_C[c])}<span class="suave">${f2(f.comp[c].valor)}</span></td>`).join('')}
      <td>${f.comp.c6?.valor != null ? `${barra(f.comp.c6.valor, COLOR_C.c6)}<span class="suave">${f2(f.comp.c6.valor)}${f.comp.c6.origen === 'equipo' ? ' ✎' : ''}</span>` : '<span class="suave">—</span>'}</td>
      <td class="num">${f.comp.c5.n || '—'}</td>
      <td class="num idc">${f2(f.v)}</td>
      <td class="rango">${f.mc.p05 === f.mc.p95 ? `${f.mc.p05}.º estable` : `${f.mc.p05}.º–${f.mc.p95}.º`}${f.similares.length ? `<span class="similar" title="${esc(textoSimilar(f))}">similar</span>` : ''}</td>
    </tr>`).join('');
  $('#t-ranking tbody').onclick = (e) => { const tr = e.target.closest('tr'); if (tr) { seleccion = tr.dataset.pid; mostrar('proyecto'); } };
  pintarCongelados();
  const sel = $('#sel-perfil'), perfiles = A.actual().perfiles;
  const actualTxt = JSON.stringify(pesos);
  sel.innerHTML = `<option value="">Pesos actuales</option><option value="__def">Por defecto</option>` +
    perfiles.map(p => `<option value="${esc(p.nombre)}" ${JSON.stringify(p.pesos) === actualTxt ? 'selected' : ''}>${esc(p.nombre)}${p.autor ? ` (${esc(p.autor)})` : ''}</option>`).join('');
  sel.onchange = () => {
    if (sel.value === '__def') pesos = { ...PESOS_DEFECTO };
    else { const p = perfiles.find(x => x.nombre === sel.value); if (p) usarPesos(p.pesos, `el perfil «${p.nombre}»`); }
    pesosUI(); pintar();
  };
}

// Fila compacta (la que se congela y la que va al CSV): sin el detalle de cada componente.
const compacta = (f) => ({ id: f.id, nombre: f.nombre, escala: f.escala, areaKm2: Math.round(f.areaKm2), puesto: f.puesto, v: +f.v.toFixed(4),
  p05: f.mc.p05, p95: f.mc.p95, comp: { c1: +f.comp.c1.valor.toFixed(4), c2: +f.comp.c2.valor.toFixed(4), c3: +f.comp.c3.valor.toFixed(4), c4: +f.comp.c4.valor.toFixed(4), c5: f.comp.c5.n || 0, c6: f.comp.c6?.valor != null ? +f.comp.c6.valor.toFixed(4) : null } });
function descargarCSV(filas, ps, nombre) {
  const cab = ['orden', 'proyecto', 'escala', 'area_km2', 'C1', 'C2', 'C3', 'C4', 'C6_depositos', 'conflictos', 'IDC', 'orden_p05', 'orden_p95', 'pesos'];
  const csv = [cab.join(';'), ...filas.map(f => [f.puesto, f.nombre, f.escala, f.areaKm2,
    ...['c1', 'c2', 'c3', 'c4'].map(c => f2(f.comp[c])), f.comp.c6 != null ? f2(f.comp.c6) : '', f.comp.c5, f2(f.v), f.p05, f.p95,
    Object.entries(ps).map(([k, v]) => `${k}=${v.toFixed(2)}`).join(' ')].map(x => `"${String(x).replace(/"/g, '""')}"`).join(';'))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
  a.download = `${nombre}.csv`; a.click();
}
$('#b-csv').onclick = () => descargarCSV(ranking().map(compacta), pesos, `idc-compilaciones-${new Date().toISOString().slice(0, 10)}`);

// ------------------------------------------------------------------ versiones de referencia
const fecha = (t) => new Date(t).toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short' });
const slug = (t) => t.normalize('NFD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
function pintarCongelados() {
  const rs = A.actual().rankings || [];
  $('#lista-rankings').innerHTML = rs.length ? rs.map(r => `<li><span style="flex:1"><b>${esc(r.nombre)}</b>
      <span class="suave">· ${fecha(r.ts)}${r.autor ? ` · ${esc(r.autor)}` : ''} · 1.º ${esc(r.filas[0]?.nombre || '')}${r.nota ? ` · ${esc(r.nota.slice(0, 120))}` : ''}</span></span>
      <button class="btn mini sec" data-ver="${esc(r.id)}">Ver</button></li>`).join('')
    : '<li class="suave">Ninguna todavía. Cuando el orden esté acordado, la jefatura lo guarda aquí.</li>';
  $('#lista-rankings').onclick = (e) => { const b = e.target.closest('[data-ver]'); if (b) verCongelado(b.dataset.ver); };
}
$('#b-congelar').onclick = async () => {
  if (pendientes.size) return alert('Espera a que termine el cálculo.');
  const filas = ranking(); if (!filas.length) return;
  const nombre = prompt('Nombre de la versión (p. ej. «Priorización 2027, comité 12-12-2026»):'); if (!nombre?.trim()) return;
  const nota = prompt('Nota o acuerdo (opcional):') ?? '';
  const perfil = A.actual().perfiles.find(p => JSON.stringify(p.pesos) === JSON.stringify(pesos))?.nombre || '';
  try {
    await A.congelarRanking({ nombre: nombre.trim(), nota, pesos: { ...pesos }, filas: filas.map(compacta),
      meta: { perfil, inventario: inv.generado, app: APP_VER, antecedentesEquipo: A.actual().antecedentes.length, descartes: A.actual().descartes.length } });
    pintar();
  } catch (e) { alerta(e); }
};
function verCongelado(rid) {
  const r = (A.actual().rankings || []).find(x => x.id === rid); if (!r) return;
  const hoy = Object.fromEntries(ranking().map(f => [f.id, f.puesto]));
  $('#dr-titulo').textContent = r.nombre;
  $('#dr-meta').innerHTML = `Guardada el ${fecha(r.ts)}${r.autor ? ` por ${esc(r.autor)}` : ''}. Pesos: ${Object.entries(r.pesos).map(([k, v]) => `${k.toUpperCase()} ${v.toFixed(2)}`).join(' · ')}${r.meta?.perfil ? ` (perfil «${esc(r.meta.perfil)}»)` : ''}.
    ${r.meta?.antecedentesEquipo != null ? `En ese momento: ${r.meta.antecedentesEquipo} antecedentes del equipo y ${r.meta.descartes} descartes; inventario del ${esc(String(r.meta.inventario || '').slice(0, 10))}.` : ''}
    ${r.nota ? `<br><b>Nota:</b> ${esc(r.nota)}` : ''}<br>«Hoy» es el orden con los datos y pesos que tienes ahora en pantalla.`;
  $('#dr-tabla tbody').innerHTML = r.filas.map(f => {
    const h = hoy[f.id], d = h ? f.puesto - h : null;
    return `<tr><td class="num">${f.puesto}</td><td>${esc(f.nombre)}</td><td class="num">${f2(f.v)}</td><td class="rango">${f.p05 === f.p95 ? `${f.p05}.º estable` : `${f.p05}.º–${f.p95}.º`}</td>
      <td class="num">${h ?? '—'}</td><td class="num">${d ? `<span class="${d > 0 ? 'sube' : 'baja'}">${d > 0 ? '▲' : '▼'} ${Math.abs(d)}</span>` : d === 0 ? '=' : 'ya no está'}</td></tr>`;
  }).join('');
  $('#dr-usar').onclick = () => { usarPesos(r.pesos, `la versión «${r.nombre}»`); pesosUI(); $('#d-ranking').close(); pintar(); };
  $('#dr-csv').onclick = () => descargarCSV(r.filas, r.pesos, `idc-${slug(r.nombre)}`);
  $('#dr-borrar').hidden = !A.esJefe();
  $('#dr-borrar').onclick = async () => {
    if (!confirm(`¿Borrar la versión de referencia «${r.nombre}»? Queda registrado en la bitácora.`)) return;
    try { await A.borrarRanking(r.id); $('#d-ranking').close(); pintar(); } catch (e) { alerta(e); }
  };
  $('#d-ranking').showModal();
}

// ------------------------------------------------------------------ mapa
let mapa = null, capas = {};
function mapaUI() {
  if (mapa) return;
  mapa = L.map('mapa', { preferCanvas: true }).setView([-22, -69], 7);
  const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap' });
  const topo = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 16, attribution: '© OpenTopoMap (CC-BY-SA)' });
  const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18, attribution: '© Esri' });
  topo.addTo(mapa);
  capas.proyectos = L.geoJSON(null, { style: estiloProyecto, onEachFeature: (f, l) => l.on('click', () => { seleccion = f.properties.id; mostrar('proyecto'); }) }).addTo(mapa);
  capas.cartas = L.layerGroup().addTo(mapa);
  // Frontera y costa: el IDC se calcula solo en la parte chilena de cada proyecto
  capas.chile = L.geoJSON(inv.chile, { interactive: false, renderer: L.svg(), style: { color: '#e6007e', weight: 3, opacity: 0.95, dashArray: '8 5', fill: false } }).addTo(mapa);
  capas.duros = L.layerGroup();
  capas.andean = L.layerGroup();
  const colores = { geocronologia: '#c0392b', estructuras: '#2c6e9e', fosiles: '#8e6c1f', yacimientos: '#666' };
  for (const [t, d] of Object.entries(inv.duros)) for (const f of d.filas)
    L.circleMarker([f[1], f[0]], { radius: 2.5, weight: 0, fillOpacity: .8, fillColor: colores[t] }).bindTooltip(`${t}${f[2] ? ': ' + f[2] : ''}`).addTo(capas.duros);
  for (const a of inv.andean) {
    const g = L.geoJSON(a.geom, { style: { color: '#7b5aa6', weight: 1, fillOpacity: .05 }, pointToLayer: (_, ll) => L.circleMarker(ll, { radius: 4, color: '#7b5aa6', weight: 1 }) });
    g.bindTooltip(`${a.autores.split(',')[0]} (${a.anio}): ${a.titulo}`); g.addTo(capas.andean);
  }
  for (const c of inv.cartas) {
    const [w, s, e, n] = c.bbox;
    L.rectangle([[s, w], [n, e]], { color: '#444', weight: 0.8, opacity: 0.55, fill: false, dashArray: c.escala >= 250000 ? '4 4' : null })
      .bindTooltip(`${c.informe} ${escTxt(c.escala)} (${c.anio || '¿año?'}): ${c.titulo}`).addTo(capas.cartas);
  }
  L.control.layers({ 'Topográfico': topo, 'Calles': osm, 'Satelital': sat },
    { 'Proyectos (color = IDC)': capas.proyectos, 'Cartas oficiales (huella)': capas.cartas, 'Frontera y costa (área evaluada)': capas.chile, 'Datos puntuales': capas.duros, 'Andean Geology': capas.andean }, { collapsed: true }).addTo(mapa);
}
const rampa = (v) => `hsl(${Math.round(20 + v * 110)}, 55%, 42%)`;
function estiloProyecto(f) {
  const e = evals[f.properties.id]; const v = e ? idc(e.comp, pesos) : 0;
  return { color: f.properties.id === seleccion ? '#000' : '#fff', weight: f.properties.id === seleccion ? 3 : 2, fillColor: rampa(v / 0.6), fillOpacity: .6 };
}
function pintarMapa() {
  if (!mapa) return;
  capas.proyectos.clearLayers();
  const ps = proyectos();
  capas.proyectos.addData(ps);
  const puesto = Object.fromEntries(ranking().map(f => [f.id, f.puesto]));
  capas.proyectos.eachLayer(l => {
    const id = l.feature.properties.id, e = evals[id];
    l.bindTooltip(`${puesto[id] ? puesto[id] + '. ' : ''}${esc(l.feature.properties.nombre)} · ${e ? f2(idc(e.comp, pesos)) : '…'}`,
      { permanent: true, direction: 'center', className: 'etiqueta-proy' });
  });
  if (!pintarMapa.encuadrado && ps.length) { mapa.fitBounds(capas.proyectos.getBounds(), { padding: [20, 20] }); pintarMapa.encuadrado = true; }
}

// ------------------------------------------------------------------ ficha del proyecto
function pintarFicha() {
  const ps = proyectos();
  if (!seleccion || !ps.some(f => f.properties.id === seleccion)) seleccion = ps[0]?.properties.id;
  const sel = $('#sel-proyecto');
  sel.innerHTML = ps.map(f => `<option value="${esc(f.properties.id)}" ${f.properties.id === seleccion ? 'selected' : ''}>${esc(f.properties.nombre)}</option>`).join('');
  sel.onchange = () => { seleccion = sel.value; pintarFicha(); };
  const e = evals[seleccion], feat = ps.find(f => f.properties.id === seleccion);
  const filas = ranking(), fila = filas.find(f => f.id === seleccion);
  $('#f-idc').textContent = fila ? f2(fila.v) : '…';
  $('#f-puesto').textContent = fila ? `${fila.puesto}.º de ${filas.length} (${fila.mc.p05}.º–${fila.mc.p95}.º)` : '…';
  if (!e || !feat) { $('#ficha').innerHTML = '<div class="tarjeta suave">Calculando…</div>'; return; }
  const ex = A.extraDe(seleccion), c = e.comp;
  const hojas = feat.properties.hojas || [];
  $('#ficha').innerHTML = `
  <div class="tarjeta">
    <h2>Ajustes del equipo</h2>
    <p class="suave">${hojas.length ? `Hojas: ${hojas.map(h => `${esc(h.codigo || '')} ${esc(h.nombre)}`).join(' · ')}. ` : ''}Área evaluada ${Math.round(e.areaKm2).toLocaleString('es-CL')} km²${e.recortado ? ` (solo la parte continental chilena, de ${Math.round(e.areaTotalKm2).toLocaleString('es-CL')} km² de las hojas)` : ''}; anillo del entorno: ${Math.round(e.anilloKm)} km; celda de datos duros: ${c.c4.celdaKm} km.</p>
    <div class="fila-flex">
      <div><label for="aj-escala">Escala objetivo</label><select id="aj-escala">${[50000, 100000, 250000].map(v => `<option value="${v}" ${v === e.escala ? 'selected' : ''}>${escTxt(v)}</option>`).join('')}</select></div>
      <div><label for="aj-extrap">Extrapolabilidad del entorno</label><select id="aj-extrap">${['alta', 'media', 'baja'].map(v => `<option ${v === (ex.extrapolabilidad || 'media') ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <div><label for="aj-confl">Conflictos conocidos (n.º)</label><input id="aj-confl" type="number" min="0" max="50" value="${Number(ex.conflictos) || 0}"></div>
      <div><label for="aj-dep">Depósitos (% del área)</label><input id="aj-dep" type="number" min="0" max="100" step="1" placeholder="${c.c6.detalle ? Math.round(c.c6.detalle.fraccion * 100) + ' (1M)' : ''}" value="${ex.depositos?.fraccion != null ? Math.round(ex.depositos.fraccion * 100) : ''}"></div>
      <div><label for="aj-dep-fuente">Fuente del % de depósitos</label><input id="aj-dep-fuente" type="text" maxlength="200" placeholder="Mapa medido (vacío = 1:1.000.000)" value="${esc(ex.depositos?.fuente || '')}"></div>
      <div><label><input type="checkbox" id="aj-geof" ${(ex.geofisica ?? c.c4.geofisica > 0) ? 'checked' : ''}> Geofísica disponible en toda el área</label></div>
    </div>
    <label for="aj-nota">Nota del equipo</label><textarea id="aj-nota" rows="2" placeholder="Por qué se ajustó algo, qué falta conseguir…">${esc(ex.nota || '')}</textarea>
  </div>
  <div class="grid2">${['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map(k => `
    <div class="tarjeta comp" style="--c:${COLOR_C[k] || 'var(--malo)'}"><div class="suave">${NOMBRE_C[k]}</div><div class="v">${c[k].valor == null ? '—' : f2(c[k].valor)}</div><div class="suave">${resumen(k, c[k], e)}</div></div>`).join('')}
  </div>
  <div class="tarjeta"><h2>C1 · Cartas oficiales dentro del área</h2>${listaCartas(c.c1.detalle, true)}</div>
  <div class="tarjeta"><h2>C2 · Entorno (anillo de ${Math.round(e.anilloKm)} km)</h2>
    <p class="suave">Cartas del anillo: ${f2(c.c2.cartas)} · datos puntuales del anillo: ${f2(c.c2.duros?.valor)} · × extrapolabilidad «${esc(c.c2.extrapolabilidad)}» (${PARAM.extrapolabilidad[c.c2.extrapolabilidad]}).</p>
    ${tablaDuros(c.c2.duros?.detalle)}${listaCartas(c.c2.detalle, false)}</div>
  <div class="tarjeta"><h2>C3 · Antecedentes ubicados en el área (${c.c3.detalle.length})</h2>
    <p class="suave">Suma de calidades ${f2(c.c3.suma)} frente a la saturación ${f2(c.c3.x0)} (crece con √área). Marca ✕ las que no corresponden: dejan de contar para todo el equipo.</p>
    <div class="fila-flex" style="margin-bottom:8px"><button class="btn" id="b-agregar-ant" style="flex:0 0 auto">+ Agregar antecedente</button></div>
    ${listaRefs(c.c3.detalle, ex.descartadas)}</div>
  <div class="tarjeta"><h2>C4 · Datos puntuales dentro del área</h2>${tablaDuros(c.c4.detalle)}
    <p class="suave">Las fuentes son las GDB publicadas. Las edades de tesis o papers (p. ej. planillas) aún no se cargan solas: súmalas como antecedente con «trae edades».</p></div>`;
  if (!A.puede(seleccion)) {
    $('#ficha').querySelectorAll('input, select, textarea').forEach(el => { el.disabled = true; });
    $('#ficha').querySelectorAll('[data-desc], [data-borrar], #b-agregar-ant').forEach(el => el.remove());
    $('#ficha').insertAdjacentHTML('afterbegin', `<div class="aviso">Solo lectura: tu código permite editar ${esc(nombresDe(A.yo().pids))}.</div>`);
  }
  $('#aj-escala').onchange = (ev) => A.fijarAjuste(seleccion, 'escala', Number(ev.target.value)).then(recalcular).catch(alerta);
  $('#aj-extrap').onchange = (ev) => A.fijarAjuste(seleccion, 'extrapolabilidad', ev.target.value).then(recalcular).catch(alerta);
  $('#aj-confl').onchange = (ev) => A.fijarAjuste(seleccion, 'conflictos', Math.max(0, Number(ev.target.value) || 0)).then(recalcular).catch(alerta);
  const guardarDep = () => {
    const v = $('#aj-dep').value.trim();
    const val = v === '' ? null : { fraccion: Math.min(100, Math.max(0, Number(v) || 0)) / 100, fuente: $('#aj-dep-fuente').value.trim().slice(0, 200) };
    A.fijarAjuste(seleccion, 'depositos', val).then(recalcular).catch(alerta);
  };
  $('#aj-dep').onchange = guardarDep; $('#aj-dep-fuente').onchange = guardarDep;
  $('#aj-geof').onchange = (ev) => A.fijarAjuste(seleccion, 'geofisica', ev.target.checked).then(recalcular).catch(alerta);
  $('#aj-nota').onchange = (ev) => A.fijarAjuste(seleccion, 'nota', ev.target.value.slice(0, 1000)).catch(alerta);
  if ($('#b-agregar-ant')) $('#b-agregar-ant').onclick = () => abrirAntecedente(e.escala);
  $('#ficha').querySelectorAll('[data-desc]').forEach(b => b.onclick = () => {
    const activo = b.dataset.estado !== '1';
    const motivo = activo ? (prompt('¿Por qué no corresponde? (opcional)') ?? null) : '';
    if (motivo === null) return;
    const cita = b.closest('li')?.querySelector('span[style]')?.firstChild?.textContent?.trim().slice(0, 200) || '';
    A.fijarDescarte(seleccion, b.dataset.desc, activo, motivo, cita).then(recalcular).catch(alerta);
  });
  $('#ficha').querySelectorAll('[data-borrar]').forEach(b => b.onclick = () => {
    if (confirm('¿Quitar este antecedente agregado a mano?')) A.borrarAntecedente(b.dataset.borrar).then(recalcular).catch(alerta);
  });
}

function resumen(k, c, e) {
  if (k === 'c1') return `${c.detalle.length} carta(s)${c.detalle.some(d => d.citada) ? ', algunas solo citadas' : ''}`;
  if (k === 'c2') return `${c.detalle.length} carta(s) en el anillo`;
  if (k === 'c3') return `${c.detalle.length} trabajo(s) distintos`;
  if (k === 'c4') return Object.entries(c.detalle).map(([t, d]) => `${t.slice(0, 5)}. ${d.puntos}`).join(' · ') + (c.geofisica ? ' · +geofísica' : '');
  if (k === 'c6') {
    if (c.valor == null) return 'sin dato: no entra en el IDC';
    if (c.origen === 'equipo') return `medido por el equipo${c.fuente ? `: ${esc(c.fuente)}` : ''}`;
    const d = c.detalle;
    return `1:1.000.000 · Q aluvial y fluvial ${pct(d.q_aluvial_fluvial)} · gravas neógenas ${pct(d.gravas_neogenas)} · otros ${pct(d.otros_depositos)}`;
  }
  return c.n ? `${c.n} conflicto(s) conocidos` : 'sin conflictos registrados';
}
function listaCartas(det, interna) {
  if (!det.length) return '<p class="suave">Ninguna.</p>';
  return `<ul class="lista">${det.map(d => `<li><span class="chip">${esc(d.id)}</span><span style="flex:1">${esc(d.titulo || '')}
    <span class="suave">· ${escTxt(d.escala)}${d.anio ? ` · ${d.anio}` : ''} · cubre ${pct(d.cobertura)} · calidad ${f2(d.calidad)}${d.decae != null ? ` · distancia ×${f2(d.decae)}` : ''}${d.citada ? ' · <b>citada, sin huella: cobertura supuesta</b>' : ''}</span></span><span class="num">${f2(d.aporte)}</span>${d.citada && d._id
      ? `<button class="btn mini sec" data-desc="${esc(d._id)}" data-estado="0" title="No corresponde (queda al final de la lista de C3, para reactivarla)">✕</button>` : ''}</li>`).join('')}</ul>`;
}
// Por qué una referencia cae en el proyecto. En las precargadas `ubicacion` es { pid: 'alta'|'media' } (topónimo del
// título; 'alta' = dos topónimos, topónimo + latitud citada o un dato puntual suyo dentro del área). En Andean Geology,
// el lugar y la confianza vienen del visor. En los antecedentes manuales `ubicacion` es texto: dónde está el material.
function ubicTxt(r) {
  if ('lugar' in r) return `· ${r.lugar ? `lugar: ${esc(r.lugar)}` : 'ubicada por su huella'}${r.confianza ? ` (confianza ${esc(r.confianza)} según Andean Geology)` : ''}`;
  if (Array.isArray(r.citada_en) && r.conf) {
    const tp = toponimosEn(r, inv.toponimos?.[seleccion]);
    const base = tp.length ? `topónimo${tp.length > 1 ? 's' : ''} del título: ${tp.map(esc).join(', ')}` : 'dato puntual de la obra dentro del área';
    return `· ubicación ${esc(r.conf)} (${base}${r.conf === 'alta' && tp.length === 1 ? ' + latitud citada o dato puntual' : ''})`;
  }
  return '';
}
function listaRefs(det, descartadas) {
  const desc = new Set(descartadas || []);
  // las descartadas no vienen en el detalle (no cuentan): se muestran al final para poder reactivarlas
  const todas = [...det];
  for (const r of inv.referencias) if (desc.has(r.id) && r.ubicacion?.[seleccion]) todas.push({ ...r, _id: r.id, conf: r.ubicacion[seleccion], aporte: 0, descartada: true });
  for (const a of inv.andean) if (desc.has(a.id)) todas.push({ ...a, _id: a.id, aporte: 0, descartada: true });
  if (!todas.length) return '<p class="suave">Ninguno todavía.</p>';
  return `<ul class="lista">${todas.map(r => `<li class="${r.descartada ? 'descartada' : ''}">
    <span class="chip">${esc(TIPO_TXT[r.tipoOriginal || r.tipo] || r.tipo)}</span>
    <span style="flex:1">${esc(r.autores || r.cita || '')}${r.anio ? ` (${esc(r.anio)})` : ''}. ${esc(r.titulo || (r.texto || '').slice(0, 160))}
      <span class="suave">${ubicTxt(r)}${r.citada_en?.length ? ` · citada en ${esc(r.citada_en.slice(0, 3).join(', '))}` : ''}${r.doi ? ` · doi ${esc(r.doi)}` : ''}${r.autorFicha ? ` · agregado por ${esc(r.autorFicha)}` : ''}${r.formatos?.length ? ` · <b>${esc(r.formatos.join(', '))}</b>` : ''}${typeof r.ubicacion === 'string' && r.ubicacion ? ` · dónde está: ${esc(r.ubicacion)}` : ''}</span></span>
    <span class="num">${f2(r.aporte)}</span>
    ${r.tipo === 'manual' || r.autorFicha != null ? `<button class="btn mini sec" data-borrar="${esc(r._id)}" title="Quitar">🗑</button>`
      : `<button class="btn mini sec" data-desc="${esc(r._id)}" data-estado="${r.descartada ? 1 : 0}" title="${r.descartada ? 'Volver a contar' : 'No corresponde'}">${r.descartada ? '↺' : '✕'}</button>`}
  </li>`).join('')}</ul>`;
}
function tablaDuros(det) {
  if (!det || !Object.keys(det).length) return '';
  return `<table><thead><tr><th>Tipo</th><th class="num">Puntos</th><th class="num">Celdas con dato</th><th class="num">Fracción</th><th class="num">Valor</th></tr></thead><tbody>
    ${Object.entries(det).map(([t, d]) => `<tr><td>${t}</td><td class="num">${d.puntos}</td><td class="num">${d.celdasConDato} / ${d.celdas}</td><td class="num">${(d.fraccion * 100).toFixed(2)} %</td><td class="num">${f2(d.valor)}</td></tr>`).join('')}
  </tbody></table>`;
}

// ------------------------------------------------------------------ antecedente manual
function abrirAntecedente(E) {
  const d = $('#d-antecedente'), f = $('#f-antecedente');
  f.reset();
  const leerForm = () => ({ cita: $('#a-cita').value.trim(), anio: Number($('#a-anio').value), tipo: $('#a-tipo').value,
    escalaMapa: Number($('#a-escala').value), descripciones: $('#a-desc').value, edades: $('#a-edades').checked,
    georref: $('#a-georref').checked, cobertura: Math.min(100, Math.max(1, Number($('#a-cob').value) || 100)) / 100,
    formatos: [...f.querySelectorAll('[name="a-fmt"]:checked')].map(x => x.value), ubicacion: $('#a-ubic').value.trim().slice(0, 300) });
  // GDB, shapefile, KMZ o ráster georreferenciado = información ya en SIG: marca «georreferenciado» sola
  f.querySelectorAll('[name="a-fmt"][data-sig]').forEach(x => x.onchange = () => {
    if (f.querySelector('[name="a-fmt"][data-sig]:checked')) $('#a-georref').checked = true; act(); });
  const act = () => { const r = leerForm(); $('#a-calidad').textContent = r.anio ? f2(calidadRubrica(r, E)) : '—'; };
  f.oninput = act; act();
  d.onclose = () => {
    if (d.returnValue !== 'ok') return;
    const r = leerForm(); if (!r.cita || !r.anio) return;
    const datos = { ...r, autores: r.cita.split(/[(.]/)[0].trim(), titulo: r.cita, calidadManual: calidadRubrica(r, E), tipoOriginal: r.tipo, tipo: 'manual' };
    const id = `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    A.agregarAntecedente(seleccion, id, datos).then(recalcular).catch(alerta);
  };
  d.showModal();
}

// Con quién se cruza y en qué fracción de los sorteos de pesos se invierte el orden
const textoSimilar = (f) => 'Se cruza con ' + f.similares.map(s => `${s.nombre} (orden invertido en ${Math.round(s.fraccion * 100)} % de los sorteos de pesos)`).join(', ');
// ------------------------------------------------------------------ pesos
// Pesos que vienen de afuera (perfil guardado, versión de referencia): si no sirven, se usan los por defecto y se avisa.
function usarPesos(w, origen) {
  const c = { ...PESOS_DEFECTO, ...completarPesos(w) };   // sin c6 (guardados antes de v14) → 0
  if (pesosValidos(c)) { pesos = c; return; }
  pesos = { ...PESOS_DEFECTO };
  alert(`Los pesos de ${origen} no sirven (C1 a C4 suman cero o hay valores fuera de rango). Se usan los pesos por defecto.`);
}
function pesosUI() {
  const cont = $('#sliders');
  cont.innerHTML = ['c1', 'c2', 'c3', 'c4', 'c6', 'c5'].map(k => `<div><label for="w-${k}">${NOMBRE_C[k]}: <b id="wv-${k}">${pesos[k].toFixed(2)}</b></label>
    <input type="range" id="w-${k}" min="0" max="1" step="0.01" value="${pesos[k]}"></div>`).join('') +
    '<p id="w-aviso" class="suave" role="status" hidden>C1 a C4 no pueden quedar todos en cero: el índice no tendría con qué calcularse. Este peso queda en 0,01.</p>';
  cont.oninput = (e) => {
    const k = e.target.id?.slice(2); if (!k || !(k in pesos)) return;
    const nuevo = { ...pesos, [k]: Number(e.target.value) };
    const bloqueado = !pesosValidos(nuevo);
    if (bloqueado) { nuevo[k] = 0.01; e.target.value = 0.01; }   // C1–C4 en cero: el último que baja queda en 0,01
    $('#w-aviso').hidden = !bloqueado;
    pesos = nuevo; $(`#wv-${k}`).textContent = pesos[k].toFixed(2); pintar();
  };
  const pares = [['c1', 'c2'], ['c1', 'c3'], ['c1', 'c4'], ['c1', 'c6'], ['c2', 'c3'], ['c2', 'c4'], ['c2', 'c6'], ['c3', 'c4'], ['c3', 'c6'], ['c4', 'c6']];
  $('#ahp').innerHTML = pares.map(([a, b], i) => `<div class="fila-flex" style="align-items:center;margin:4px 0">
    <span style="flex:1 1 200px">${NOMBRE_C[a].slice(3)} <b>vs</b> ${NOMBRE_C[b].slice(3)}</span>
    <select data-par="${i}" style="flex:0 1 260px">${[[5, `${a.toUpperCase()} mucho más`], [3, `${a.toUpperCase()} más`], [1, 'igual'], [1 / 3, `${b.toUpperCase()} más`], [1 / 5, `${b.toUpperCase()} mucho más`]]
      .map(([v, t]) => `<option value="${v}" ${v === 1 ? 'selected' : ''}>${t}</option>`).join('')}</select></div>`).join('') +
    '<button class="btn sec" id="b-ahp" style="margin-top:6px">Calcular pesos desde la comparación</button>';
  $('#b-ahp').onclick = () => {
    // AHP: matriz recíproca → media geométrica por fila → normalizar; C5 no entra (es penalización)
    const k = ['c1', 'c2', 'c3', 'c4', 'c6'], M = k.map(() => k.map(() => 1));
    document.querySelectorAll('#ahp select').forEach(s => { const [a, b] = pares[s.dataset.par].map(x => k.indexOf(x)); const v = Number(s.value); M[a][b] = v; M[b][a] = 1 / v; });
    const g = M.map(f => Math.pow(f.reduce((p, x) => p * x, 1), 1 / k.length)), s = g.reduce((a, b) => a + b, 0);
    k.forEach((c, i) => { pesos[c] = +(g[i] / s).toFixed(3); });
    pesosUI(); pintar();
  };
}
$('#b-guardar-perfil').onclick = () => {
  const n = $('#nombre-perfil').value.trim(); if (!n) return alert('Ponle un nombre al perfil.');
  A.guardarPerfil(n, { ...pesos }).then(() => { alert('Perfil guardado.'); pintar(); }).catch(alerta);
};
$('#b-pesos-defecto').onclick = () => { pesos = { ...PESOS_DEFECTO }; pesosUI(); pintar(); };

// ------------------------------------------------------------------ equipo y datos
async function conectar(manual = true) {
  A.fijarConf({ autor: $('#cfg-autor').value.trim(), equipo: $('#cfg-equipo').value.trim() });
  const est = $('#estado-equipo'), aviso = $('#aviso-modo');
  try {
    const r = await A.sincronizar();
    if (r.modo === 'local') {
      est.textContent = 'Sin código: los cambios quedan solo en este navegador.';
      aviso.hidden = false; aviso.textContent = 'Modo local: lo que agregues no se comparte. Para trabajar en equipo, ingresa el código en «Equipo y datos».';
    } else {
      const y = A.yo();
      est.textContent = `Conectado como ${y.nombre || '(sin nombre)'} · ${y.rol === 'jefe' ? 'jefatura: puedes editar todo, crear códigos y guardar versiones de referencia'
        : `jefe de proyecto: editas ${nombresDe(y.pids)}`}.${r.pendientes ? ` ${r.pendientes} cambio(s) esperan conexión.` : ''}${r.rechazados ? ` El servidor no aceptó ${r.rechazados} cambio(s) hechos sin conexión: revisa tu proyecto.` : ''}`;
      aviso.hidden = true;
    }
  } catch (e) {
    est.textContent = e.status === 401 ? 'Código de equipo incorrecto.' : `Sin conexión con el servidor (${e.message}). Se usa la última copia guardada.`;
    aviso.hidden = false; aviso.textContent = est.textContent;
  }
  aplicarRol(); insignia(); accesosCache = null;
  recalcular();
  if (manual) mostrar('ranking');
}
const nombreDe = (pid) => proyectos().find(f => f.properties.id === pid)?.properties.nombre || pid;
const nombresDe = (pids) => pids === '*' ? 'todos los proyectos' : (pids || []).map(nombreDe).join(', ') || 'ningún proyecto';
function aplicarRol() {
  const jefe = A.esJefe(), equipo = !!A.conf().equipo;
  document.querySelectorAll('.solo-jefe').forEach(el => { el.hidden = !jefe; });
  $('#c-accesos').hidden = !(jefe && equipo);
  $('#aviso-perfil').hidden = jefe;
  $('#campo-autor').hidden = equipo && !jefe;
}

// ------------------------------------------------------------------ bitácora
const K_VISTO = 'rankcomp.bit-visto';
const visto = () => Number(leerLS(K_VISTO)) || 0;
let bitExtra = [];              // páginas antiguas traídas con «cargar más»
function insignia() {
  const yoN = A.yo().nombre, v = visto();
  const n = (A.actual().bitacora || []).filter(b => b.n > v && b.autor !== yoN).length;
  $('#ins-bitacora').textContent = n ? (n > 99 ? '99+' : n) : '';
}
function pintarBitacora() {
  const todas = [...(A.actual().bitacora || []), ...bitExtra];
  const sp = $('#bit-proy'), sa = $('#bit-autor'), vp = sp.value, va = sa.value;
  const pids = [...new Set(todas.map(b => b.pid).filter(Boolean))], autores = [...new Set(todas.map(b => b.autor).filter(Boolean))].sort();
  sp.innerHTML = `<option value="">Todos</option><option value="__gen" ${vp === '__gen' ? 'selected' : ''}>Generales (pesos, versiones, códigos)</option>` +
    pids.map(p => `<option value="${esc(p)}" ${p === vp ? 'selected' : ''}>${esc(nombreDe(p))}</option>`).join('');
  sa.innerHTML = `<option value="">Todas</option>` + autores.map(a => `<option ${a === va ? 'selected' : ''}>${esc(a)}</option>`).join('');
  const v = visto(), solo = $('#bit-nuevo').checked;
  const filas = todas.filter(b => (!vp || (vp === '__gen' ? !b.pid : b.pid === vp)) && (!va || b.autor === va) && (!solo || (b.n > v && b.autor !== A.yo().nombre)));
  const yoN = A.yo().nombre;
  $('#lista-bitacora').innerHTML = filas.map(b => `<li class="${b.n > v && b.autor !== yoN ? 'nuevo' : ''}"><span class="chip">${fecha(b.ts)}</span>
    <span style="flex:1"><b>${esc(b.autor || '¿?')}</b>${b.rol === 'jefe' ? ' <span class="suave">(jefatura)</span>' : ''} ${esc(b.accion)}${b.pid ? ` en <a href="#" data-pid="${esc(b.pid)}">${esc(nombreDe(b.pid))}</a>` : ''}
    <span class="suave">· ${esc(b.detalle || '')}</span></span></li>`).join('');
  $('#bit-vacia').hidden = !!todas.length;
  const ultima = todas[todas.length - 1];
  $('#b-bit-mas').hidden = !(A.conf().equipo && todas.length >= 300 && ultima);
  $('#b-bit-mas').onclick = async () => { try { bitExtra.push(...await A.bitacoraMas(ultima.n)); pintarBitacora(); } catch (e) { alerta(e); } };
  $('#lista-bitacora').onclick = (e) => { const a = e.target.closest('[data-pid]'); if (a) { e.preventDefault(); seleccion = a.dataset.pid; mostrar('proyecto'); } };
}
['#bit-proy', '#bit-autor', '#bit-nuevo'].forEach(s => { $(s).onchange = pintarBitacora; });
$('#b-visto').onclick = () => { const m = Math.max(0, ...(A.actual().bitacora || []).map(b => b.n)); fijarLS(K_VISTO, String(m)); insignia(); pintarBitacora(); };

// ------------------------------------------------------------------ jefatura: códigos de acceso
let accesosCache = null;
async function pintarAccesos(forzar = false) {
  if ($('#c-accesos').hidden) return;
  if (!$('#acc-pids').children.length) $('#acc-pids').innerHTML = proyectos().map(f => `<label><input type="checkbox" value="${esc(f.properties.id)}"> ${esc(f.properties.nombre)}</label>`).join('');
  if (!accesosCache || forzar) { try { accesosCache = await A.listarAccesos(); } catch (e) { $('#lista-accesos').innerHTML = `<li class="suave">No se pudo leer: ${esc(e.message)}</li>`; return; } }
  $('#lista-accesos').innerHTML = accesosCache.length ? accesosCache.map(a => `<li class="${a.activo ? '' : 'descartada'}"><span style="flex:1"><b>${esc(a.nombre)}</b>
      <span class="suave">· ${esc(nombresDe(a.pids))} · creado ${fecha(a.ts)}${a.activo ? '' : ' · revocado'}</span></span>
      ${a.activo ? `<button class="btn mini sec" data-revocar="${esc(a.id)}">Revocar</button>` : ''}</li>`).join('')
    : '<li class="suave">Ninguno todavía.</li>';
  $('#lista-accesos').onclick = async (e) => {
    const b = e.target.closest('[data-revocar]'); if (!b) return;
    const a = accesosCache.find(x => x.id === b.dataset.revocar);
    if (!confirm(`¿Revocar el código de ${a.nombre}? Deja de poder entrar; lo que agregó se mantiene.`)) return;
    try { await A.revocarAcceso(a.id); await A.sincronizar(); insignia(); pintarAccesos(true); } catch (er) { alerta(er); }
  };
}
$('#b-crear-acceso').onclick = async () => {
  const nombre = $('#acc-nombre').value.trim(), pids = [...document.querySelectorAll('#acc-pids input:checked')].map(i => i.value);
  if (!nombre) return alert('Escribe el nombre de la persona.');
  if (!pids.length) return alert('Elige al menos un proyecto.');
  try {
    const r = await A.crearAcceso(nombre, pids);
    $('#acc-nuevo').hidden = false; $('#b-copiar-codigo').textContent = 'Copiar';
    $('#acc-nuevo-txt').textContent = `Código de ${nombre} (${nombresDe(pids)}). Se muestra solo ahora:`;
    $('#acc-codigo').textContent = r.codigo;
    $('#acc-nombre').value = ''; document.querySelectorAll('#acc-pids input').forEach(i => { i.checked = false; });
    await A.sincronizar(); insignia(); pintarAccesos(true);
  } catch (e) { alerta(e); }
};
$('#b-copiar-codigo').onclick = () => navigator.clipboard?.writeText($('#acc-codigo').textContent).then(() => { $('#b-copiar-codigo').textContent = 'Copiado'; });
$('#b-conectar').onclick = () => conectar(true);
// Estado nuevo del servidor (tras un cambio propio, o al volver a la pestaña después de un rato)
addEventListener('rankcomp-estado', () => { aplicarRol(); insignia(); recalcular(); });
let ultimaSync = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !A.conf().equipo || Date.now() - ultimaSync < 60000) return;
  ultimaSync = Date.now();
  A.sincronizar().then(() => dispatchEvent(new Event('rankcomp-estado'))).catch(() => {});
});

$('#arch-proy').onchange = async (ev) => {
  const file = ev.target.files[0]; if (!file) return;
  const st = $('#estado-carga');
  try {
    const feats = await leerArchivo(file, Number($('#esc-proy').value));
    if (!feats.length) throw new Error('No se encontraron polígonos');
    for (const f of feats) await A.guardarProyecto(f.properties.id, f);
    st.textContent = `${feats.length} proyecto(s) agregados: ${feats.map(f => f.properties.nombre).join(', ')}.`;
    pintarMapa.encuadrado = false; recalcular();
  } catch (e) { st.textContent = `No se pudo leer: ${e.message}`; }
  ev.target.value = '';
};

function infoInventario() {
  const n = (t) => inv.duros[t]?.filas.length ?? 0;
  const ub = inv.referencias.filter(r => Object.keys(r.ubicacion || {}).length).length;
  $('#info-inventario').innerHTML = `Generado el ${inv.generado.replace('T', ' ')} con <code>tools/precargar.py</code>.<br>
    ${inv.cartas.length} cartas oficiales con huella · ${inv.referencias.length} referencias de ${new Set(inv.referencias.flatMap(r => r.citada_en || [])).size} cartas (${ub} ubicadas en algún proyecto por topónimo IGM) ·
    ${inv.andean.length} artículos de Andean Geology · ${n('geocronologia')} dataciones, ${n('estructuras')} estructuras, ${n('fosiles')} fósiles y ${n('yacimientos')} yacimientos de las GDB publicadas (visor GeoChile).<br>
    Fuentes: manifest de cartas-geologicas-sernageomin, PDF del RAG de Cartas, articulos.geojson de Andean Geology, topónimos del IGM (citar IGM). Versión de la app ${APP_VER}.`;
}

// ------------------------------------------------------------------ ayuda e instalar
const leerLS = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const fijarLS = (k, v) => { try { localStorage.setItem(k, v); } catch { /* */ } };
let paso = 0;
function ayudaUI() {
  const t = [...document.querySelectorAll('#tarjetas-ayuda > div')];
  const ver = () => { t.forEach((d, i) => d.classList.toggle('activa', i === paso)); $('#puntos-ayuda').innerHTML = t.map((_, i) => `<i class="${i === paso ? 'activa' : ''}"></i>`).join(''); $('#ay-sig').textContent = paso === t.length - 1 ? 'Empezar' : 'Siguiente'; $('#ay-ant').style.visibility = paso ? 'visible' : 'hidden'; };
  $('#ay-sig').onclick = () => { if (paso === t.length - 1) { $('#d-ayuda').close(); fijarLS('rankcomp.ayuda-vista', '1'); } else { paso++; ver(); } };
  $('#ay-ant').onclick = () => { paso = Math.max(0, paso - 1); ver(); };
  $('#b-ayuda').onclick = abrirAyuda; ver();
}
function abrirAyuda() { paso = 0; ayudaUI(); $('#d-ayuda').showModal(); }

let promptInstalar = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); promptInstalar = e; mostrarBanner(); });
function mostrarBanner() {
  if (matchMedia('(display-mode: standalone)').matches) return;
  try { if (sessionStorage.getItem('rankcomp.banner-cerrado')) return; } catch { /* */ }
  $('#banner-instalar').style.display = 'flex';
}
async function instalar() {
  if (promptInstalar) { promptInstalar.prompt(); await promptInstalar.userChoice; promptInstalar = null; $('#banner-instalar').style.display = 'none'; return; }
  const ua = navigator.userAgent;
  const pasos = /iPhone|iPad/.test(ua) ? ['Toca el botón Compartir (cuadrado con flecha) abajo.', 'Elige «Agregar a pantalla de inicio».', 'Confirma con «Agregar».']
    : /SamsungBrowser/.test(ua) ? ['Toca el menú ☰ abajo a la derecha.', 'Elige «Agregar página a» → «Pantalla de inicio».']
    : /Firefox/.test(ua) ? ['Abre el menú ⋮.', 'Elige «Instalar» o «Agregar a pantalla de inicio».']
    : ['Abre el menú ⋮ del navegador (arriba a la derecha).', 'Elige «Instalar Disponibilidad para compilación» o «Agregar a pantalla de inicio».', 'Confirma.'];
  $('#pasos-instalar').innerHTML = pasos.map(p => `<li>${p}</li>`).join('');
  $('#d-instalar').showModal();
}
function instalarUI() {
  $('#b-instalar').onclick = instalar; $('#bi-instalar').onclick = instalar;
  $('#bi-cerrar').onclick = () => { $('#banner-instalar').style.display = 'none'; try { sessionStorage.setItem('rankcomp.banner-cerrado', '1'); } catch { /* */ } };
  if (!matchMedia('(display-mode: standalone)').matches && !/iPhone|iPad/.test(navigator.userAgent)) setTimeout(() => { if (!promptInstalar) mostrarBanner(); }, 4000);
}
const alerta = (e) => alert((e.status === 403 ? `No permitido: ${e.message}.` : `No se pudo guardar: ${e.message}.`)
  + (e.revertido ? ' El cambio se deshizo en pantalla: queda lo que está en el servidor.' : ''));
// Estado de cada cambio en modo equipo: pendiente, guardado, en cola (sin conexión) o rechazado.
const TXT_CAMBIO = { pendiente: 'Enviando cambio…', guardado: 'Cambio guardado en el servidor.',
  encolado: 'Sin conexión: el cambio quedó en este navegador y se enviará al reconectar.', rechazado: 'Cambio rechazado por el servidor; se deshizo.' };
let tAvisoCambio = null;
addEventListener('rankcomp-cambio', (ev) => {
  const el = $('#aviso-cambio'); if (!el) return;
  const { fase } = ev.detail;
  el.textContent = TXT_CAMBIO[fase] || ''; el.dataset.fase = fase; el.hidden = false;
  clearTimeout(tAvisoCambio);
  if (fase === 'guardado') tAvisoCambio = setTimeout(() => { el.hidden = true; }, 3000);
});

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
iniciar().catch(e => { document.querySelector('main').innerHTML = `<div class="tarjeta">No se pudieron cargar los datos: ${esc(e.message)}</div>`; });
