// ranking-compilaciones-api — estado compartido del equipo (cuenta Cloudflare geologiadechile).
//
//   GET    /v1/estado                       todo lo agregado por el equipo + quién soy + bitácora reciente
//   PUT    /v1/ajuste/:pid/:clave           {valor}                     jefatura o jefe del proyecto
//   POST   /v1/antecedente/:pid             {id, datos}                 jefatura o jefe del proyecto
//   DELETE /v1/antecedente/:id                                          jefatura o jefe del proyecto
//   PUT    /v1/descarte/:pid/:ref           {motivo, activo}            jefatura o jefe del proyecto
//   PUT    /v1/perfil/:nombre               {pesos}                     jefatura
//   PUT    /v1/proyecto/:pid                {feature}                   jefatura
//   DELETE /v1/proyecto/:pid                                            jefatura
//   POST   /v1/ranking                      {nombre, nota, pesos, filas, meta}   jefatura (congela un ranking)
//   DELETE /v1/ranking/:id                                              jefatura
//   GET    /v1/accesos                                                  jefatura
//   POST   /v1/acceso                       {nombre, pids}  → {codigo}  jefatura (el código se muestra una sola vez)
//   DELETE /v1/acceso/:id                                               jefatura
//   GET    /v1/bitacora?pid=&antes=                                     todos (300 por página)
//
// Acceso: cabecera X-Equipo con un código.
//   - Código de jefatura: su sha256 está en el secreto EQUIPO_SHA256. El nombre lo da X-Autor.
//   - Códigos de jefe de proyecto: los crea la jefatura; D1 guarda solo el sha256, con el nombre y los proyectos
//     que puede editar. El nombre sale del código (no de X-Autor), así la autoría no se puede suplantar.

const ORIGENES = [
  /^https:\/\/cvenegas-sernageomin\.github\.io$/,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/,
];
const RE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/;   // ids de Andean Geology llevan mayúsculas (V43n2-a05)
const CLAVES = new Set(['escala', 'extrapolabilidad', 'conflictos', 'geofisica', 'nota', 'depositos']);
const MAX_CUERPO = 2 * 1024 * 1024;

export default {
  async fetch(req, env) {
    const cors = corsDe(req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      const r = await rutear(req, env);
      for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
      return r;
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      return json({ error: e.message || String(e) }, status, cors);
    }
  },
};

async function rutear(req, env) {
  const url = new URL(req.url);
  const p = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (p[0] !== 'v1') throw err(404, 'ruta desconocida');
  const db = env.DB;
  const yo = await autorizar(req, env);
  const autor = yo.nombre;
  const ts = new Date().toISOString();
  const [, recurso, a, b] = p;
  const jefe = () => { if (yo.rol !== 'jefe') throw err(403, 'solo la jefatura puede hacer esto'); };
  const puede = (pid) => { if (yo.rol !== 'jefe' && !yo.pids.includes(pid)) throw err(403, 'tu código no permite editar este proyecto'); };
  const log = (accion, pid, detalle) => db.prepare('INSERT INTO bitacora (ts, autor, rol, accion, pid, detalle) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(ts, autor, yo.rol, accion, pid ?? null, String(detalle ?? '').slice(0, 400)).run();
  const q = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;

  if (recurso === 'estado' && req.method === 'GET') {
    return json({
      yo: { nombre: yo.nombre, rol: yo.rol, pids: yo.pids },
      ajustes: await q('SELECT pid, clave, valor, autor, ts FROM ajustes'),
      antecedentes: (await q('SELECT id, pid, datos, autor, ts FROM antecedentes WHERE borrado = 0'))
        .map(r => ({ ...r, datos: JSON.parse(r.datos) })),
      descartes: await q('SELECT pid, ref, motivo, autor, ts FROM descartes WHERE activo = 1'),
      perfiles: (await q('SELECT nombre, pesos, autor, ts FROM perfiles')).map(r => ({ ...r, pesos: JSON.parse(r.pesos) })),
      proyectos: (await q('SELECT pid, feature, autor, ts FROM proyectos WHERE borrado = 0'))
        .map(r => ({ ...r, feature: JSON.parse(r.feature) })),
      rankings: (await q('SELECT id, nombre, nota, pesos, filas, meta, autor, ts FROM rankings WHERE borrado = 0 ORDER BY ts DESC'))
        .map(r => ({ ...r, pesos: JSON.parse(r.pesos), filas: JSON.parse(r.filas), meta: JSON.parse(r.meta || '{}') })),
      bitacora: await q('SELECT n, ts, autor, rol, accion, pid, detalle FROM bitacora ORDER BY n DESC LIMIT 300'),
      ts,
    });
  }
  if (recurso === 'bitacora' && req.method === 'GET') {
    const pid = url.searchParams.get('pid'), antes = Number(url.searchParams.get('antes')) || 2 ** 53;
    if (pid) id(pid);
    return json({ bitacora: pid
      ? await q('SELECT n, ts, autor, rol, accion, pid, detalle FROM bitacora WHERE pid = ? AND n < ? ORDER BY n DESC LIMIT 300', pid, antes)
      : await q('SELECT n, ts, autor, rol, accion, pid, detalle FROM bitacora WHERE n < ? ORDER BY n DESC LIMIT 300', antes) });
  }
  if (recurso === 'ajuste' && req.method === 'PUT') {
    id(a); if (!CLAVES.has(b)) throw err(400, 'clave inválida'); puede(a);
    const { valor } = await cuerpo(req);
    await db.prepare('INSERT INTO ajustes (pid, clave, valor, autor, ts) VALUES (?, ?, ?, ?, ?) ' +
      'ON CONFLICT (pid, clave) DO UPDATE SET valor = excluded.valor, autor = excluded.autor, ts = excluded.ts')
      .bind(a, b, JSON.stringify(valor), autor, ts).run();
    await log('ajuste', a, `${b} = ${typeof valor === 'string' ? valor.slice(0, 200) : JSON.stringify(valor)}`);
    return json({ ok: true, ts });
  }
  if (recurso === 'antecedente' && req.method === 'POST') {
    id(a); puede(a); const { id: aid, datos } = await cuerpo(req); id(aid);
    if (!datos || typeof datos !== 'object') throw err(400, 'datos inválidos');
    const previo = await db.prepare('SELECT pid FROM antecedentes WHERE id = ?').bind(aid).first();
    if (previo && previo.pid !== a) throw err(409, 'ese id ya existe en otro proyecto');
    await db.prepare('INSERT OR REPLACE INTO antecedentes (id, pid, datos, autor, ts, borrado) VALUES (?, ?, ?, ?, ?, 0)')
      .bind(aid, a, JSON.stringify(datos), autor, ts).run();
    await log('agrega antecedente', a, `${datos.cita || datos.titulo || aid}${datos.calidadManual != null ? ` (calidad ${Number(datos.calidadManual).toFixed(2)})` : ''}`);
    return json({ ok: true, ts });
  }
  if (recurso === 'antecedente' && req.method === 'DELETE') {
    id(a);
    const fila = await db.prepare('SELECT pid, datos FROM antecedentes WHERE id = ?').bind(a).first();
    if (!fila) throw err(404, 'antecedente inexistente');
    puede(fila.pid);
    await db.prepare('UPDATE antecedentes SET borrado = 1, autor = ?, ts = ? WHERE id = ?').bind(autor, ts, a).run();
    const d = JSON.parse(fila.datos);
    await log('quita antecedente', fila.pid, d.cita || d.titulo || a);
    return json({ ok: true, ts });
  }
  if (recurso === 'descarte' && req.method === 'PUT') {
    id(a); id(b); puede(a); const { motivo = '', activo = true, cita = '' } = await cuerpo(req);
    await db.prepare('INSERT INTO descartes (pid, ref, motivo, autor, ts, activo) VALUES (?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT (pid, ref) DO UPDATE SET motivo = excluded.motivo, autor = excluded.autor, ts = excluded.ts, activo = excluded.activo')
      .bind(a, b, String(motivo).slice(0, 300), autor, ts, activo ? 1 : 0).run();
    await log(activo ? 'descarta referencia' : 'reactiva referencia', a, `${String(cita).slice(0, 200) || b}${motivo ? ` — ${String(motivo).slice(0, 150)}` : ''}`);
    return json({ ok: true, ts });
  }
  if (recurso === 'perfil' && req.method === 'PUT') {
    jefe();
    const nombre = String(a || '').slice(0, 60); if (!nombre) throw err(400, 'nombre vacío');
    const { pesos } = await cuerpo(req);
    if (!pesosValidos(pesos)) throw err(400, 'pesos inválidos');
    await db.prepare('INSERT OR REPLACE INTO perfiles (nombre, pesos, autor, ts) VALUES (?, ?, ?, ?)')
      .bind(nombre, JSON.stringify(pesos), autor, ts).run();
    await log('guarda perfil de pesos', null, `${nombre}: ${Object.entries(pesos).map(([k, v]) => `${k}=${Number(v).toFixed(2)}`).join(' ')}`);
    return json({ ok: true, ts });
  }
  if (recurso === 'proyecto' && req.method === 'PUT') {
    jefe(); id(a); const { feature } = await cuerpo(req);
    if (feature?.type !== 'Feature' || !/Polygon$/.test(feature?.geometry?.type || '')) throw err(400, 'feature inválido');
    await db.prepare('INSERT OR REPLACE INTO proyectos (pid, feature, autor, ts, borrado) VALUES (?, ?, ?, ?, 0)')
      .bind(a, JSON.stringify(feature), autor, ts).run();
    await log('agrega proyecto', a, feature.properties?.nombre || a);
    return json({ ok: true, ts });
  }
  if (recurso === 'proyecto' && req.method === 'DELETE') {
    jefe(); id(a);
    await db.prepare('UPDATE proyectos SET borrado = 1, autor = ?, ts = ? WHERE pid = ?').bind(autor, ts, a).run();
    await log('quita proyecto', a, a);
    return json({ ok: true, ts });
  }
  if (recurso === 'ranking' && req.method === 'POST') {
    jefe();
    const { nombre, nota = '', pesos, filas, meta = {} } = await cuerpo(req);
    const n = String(nombre || '').trim().slice(0, 80); if (!n) throw err(400, 'nombre vacío');
    if (!pesosValidos(pesos) || !Array.isArray(filas) || !filas.length) throw err(400, 'versión inválida');
    const rid = 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await db.prepare('INSERT INTO rankings (id, nombre, nota, pesos, filas, meta, autor, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(rid, n, String(nota).slice(0, 1000), JSON.stringify(pesos), JSON.stringify(filas), JSON.stringify(meta), autor, ts).run();
    await log('guarda versión de referencia', null, `${n}: ${filas.slice(0, 3).map(f => `${f.puesto}. ${f.nombre}`).join(', ')}…`);
    return json({ ok: true, id: rid, ts });
  }
  if (recurso === 'ranking' && req.method === 'DELETE') {
    jefe(); id(a);
    const r = await db.prepare('SELECT nombre FROM rankings WHERE id = ?').bind(a).first();
    await db.prepare('UPDATE rankings SET borrado = 1 WHERE id = ?').bind(a).run();
    await log('borra versión de referencia', null, r?.nombre || a);
    return json({ ok: true, ts });
  }
  if (recurso === 'accesos' && req.method === 'GET') {
    jefe();
    return json({ accesos: (await q('SELECT id, nombre, pids, autor, ts, activo FROM accesos ORDER BY ts DESC'))
      .map(r => ({ ...r, pids: JSON.parse(r.pids) })) });
  }
  if (recurso === 'acceso' && req.method === 'POST') {
    jefe();
    const { nombre, pids } = await cuerpo(req);
    const n = String(nombre || '').trim().slice(0, 40); if (!n) throw err(400, 'falta el nombre');
    if (!Array.isArray(pids) || !pids.length) throw err(400, 'elige al menos un proyecto');
    pids.forEach(id);
    const codigo = generarCodigo();
    const aid = 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await db.prepare('INSERT INTO accesos (id, sha, nombre, pids, autor, ts, activo) VALUES (?, ?, ?, ?, ?, ?, 1)')
      .bind(aid, await sha256(codigo), n, JSON.stringify(pids), autor, ts).run();
    await log('crea acceso', null, `${n}: ${pids.join(', ')}`);
    return json({ ok: true, id: aid, codigo });
  }
  if (recurso === 'acceso' && req.method === 'DELETE') {
    jefe(); id(a);
    const r = await db.prepare('SELECT nombre FROM accesos WHERE id = ?').bind(a).first();
    if (!r) throw err(404, 'acceso inexistente');
    await db.prepare('UPDATE accesos SET activo = 0 WHERE id = ?').bind(a).run();
    await log('revoca acceso', null, r.nombre);
    return json({ ok: true, ts });
  }
  throw err(404, 'ruta desconocida');
}

async function autorizar(req, env) {
  const codigo = (req.headers.get('X-Equipo') || '').trim();
  if (!env.EQUIPO_SHA256) throw err(503, 'falta configurar EQUIPO_SHA256');
  if (!codigo) throw err(401, 'código incorrecto');
  const h = await sha256(codigo);
  if (h === env.EQUIPO_SHA256) {
    return { rol: 'jefe', nombre: (req.headers.get('X-Autor') || '').trim().slice(0, 40) || 'Jefatura', pids: '*' };
  }
  const r = await env.DB.prepare('SELECT nombre, pids FROM accesos WHERE sha = ? AND activo = 1').bind(h).first();
  if (!r) throw err(401, 'código incorrecto');
  return { rol: 'proyecto', nombre: r.nombre, pids: JSON.parse(r.pids) };
}

async function sha256(t) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))]
    .map(x => x.toString(16).padStart(2, '0')).join('');
}
function generarCodigo() {
  // 10 caracteres de un alfabeto sin ambiguos (sin 0/O, 1/I/L): ~50 bits
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', b = crypto.getRandomValues(new Uint8Array(10));
  const s = [...b].map(x => abc[x % abc.length]).join('');
  return `PRY-${s.slice(0, 5)}-${s.slice(5)}`;
}
const pesosValidos = (p) => p && ['c1', 'c2', 'c3', 'c4', 'c5'].every(k => typeof p[k] === 'number' && p[k] >= 0 && p[k] <= 1)
  && (p.c6 == null || (typeof p.c6 === 'number' && p.c6 >= 0 && p.c6 <= 1));   // c6 (depósitos) es opcional: perfiles anteriores no lo traen

async function cuerpo(req) {
  const t = await req.text();
  if (t.length > MAX_CUERPO) throw err(413, 'cuerpo demasiado grande');
  try { return JSON.parse(t || '{}'); } catch { throw err(400, 'JSON inválido'); }
}
const id = (x) => { if (!RE_ID.test(x || '')) throw err(400, `id inválido: ${x}`); };
const err = (status, message) => Object.assign(new Error(message), { status });
const json = (o, status = 200, h = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...h } });
function corsDe(req) {
  const o = req.headers.get('Origin') || '';
  if (!ORIGENES.some(r => r.test(o))) return {};
  return {
    'access-control-allow-origin': o, vary: 'Origin',
    'access-control-allow-methods': 'GET, PUT, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type, x-equipo, x-autor', 'access-control-max-age': '86400',
  };
}
