// ranking-compilaciones-api — estado compartido del equipo (cuenta Cloudflare geologiadechile).
//
//   GET    /v1/estado                       todo lo agregado por el equipo
//   PUT    /v1/ajuste/:pid/:clave           {valor}
//   POST   /v1/antecedente/:pid             {id, datos}
//   DELETE /v1/antecedente/:id
//   PUT    /v1/descarte/:pid/:ref           {motivo, activo}
//   PUT    /v1/perfil/:nombre               {pesos}
//   PUT    /v1/proyecto/:pid                {feature}
//   DELETE /v1/proyecto/:pid
//
// Acceso: cabecera X-Equipo con el código del equipo; el Worker solo guarda sha256(código) en el
// secreto EQUIPO_SHA256. X-Autor (nombre corto) queda registrado en cada fila.

const ORIGENES = [
  /^https:\/\/cvenegas-sernageomin\.github\.io$/,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/,
];
const RE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/;   // ids de Andean Geology llevan mayúsculas (V43n2-a05)
const CLAVES = new Set(['escala', 'extrapolabilidad', 'conflictos', 'geofisica', 'nota']);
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
  await autorizar(req, env);
  const autor = (req.headers.get('X-Autor') || '').slice(0, 40);
  const ts = new Date().toISOString();
  const db = env.DB;
  const [, recurso, a, b] = p;

  if (recurso === 'estado' && req.method === 'GET') {
    const q = async (sql) => (await db.prepare(sql).all()).results;
    return json({
      ajustes: await q('SELECT pid, clave, valor, autor, ts FROM ajustes'),
      antecedentes: (await q('SELECT id, pid, datos, autor, ts FROM antecedentes WHERE borrado = 0'))
        .map(r => ({ ...r, datos: JSON.parse(r.datos) })),
      descartes: await q('SELECT pid, ref, motivo, autor, ts FROM descartes WHERE activo = 1'),
      perfiles: (await q('SELECT nombre, pesos, autor, ts FROM perfiles')).map(r => ({ ...r, pesos: JSON.parse(r.pesos) })),
      proyectos: (await q('SELECT pid, feature, autor, ts FROM proyectos WHERE borrado = 0'))
        .map(r => ({ ...r, feature: JSON.parse(r.feature) })),
      ts,
    });
  }
  if (recurso === 'ajuste' && req.method === 'PUT') {
    id(a); if (!CLAVES.has(b)) throw err(400, 'clave inválida');
    const { valor } = await cuerpo(req);
    await db.prepare('INSERT INTO ajustes (pid, clave, valor, autor, ts) VALUES (?, ?, ?, ?, ?) ' +
      'ON CONFLICT (pid, clave) DO UPDATE SET valor = excluded.valor, autor = excluded.autor, ts = excluded.ts')
      .bind(a, b, JSON.stringify(valor), autor, ts).run();
    return json({ ok: true, ts });
  }
  if (recurso === 'antecedente' && req.method === 'POST') {
    id(a); const { id: aid, datos } = await cuerpo(req); id(aid);
    if (!datos || typeof datos !== 'object') throw err(400, 'datos inválidos');
    await db.prepare('INSERT OR REPLACE INTO antecedentes (id, pid, datos, autor, ts, borrado) VALUES (?, ?, ?, ?, ?, 0)')
      .bind(aid, a, JSON.stringify(datos), autor, ts).run();
    return json({ ok: true, ts });
  }
  if (recurso === 'antecedente' && req.method === 'DELETE') {
    id(a);
    await db.prepare('UPDATE antecedentes SET borrado = 1, autor = ?, ts = ? WHERE id = ?').bind(autor, ts, a).run();
    return json({ ok: true, ts });
  }
  if (recurso === 'descarte' && req.method === 'PUT') {
    id(a); id(b); const { motivo = '', activo = true } = await cuerpo(req);
    await db.prepare('INSERT INTO descartes (pid, ref, motivo, autor, ts, activo) VALUES (?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT (pid, ref) DO UPDATE SET motivo = excluded.motivo, autor = excluded.autor, ts = excluded.ts, activo = excluded.activo')
      .bind(a, b, String(motivo).slice(0, 300), autor, ts, activo ? 1 : 0).run();
    return json({ ok: true, ts });
  }
  if (recurso === 'perfil' && req.method === 'PUT') {
    const nombre = String(a || '').slice(0, 60); if (!nombre) throw err(400, 'nombre vacío');
    const { pesos } = await cuerpo(req);
    if (!pesos || ['c1', 'c2', 'c3', 'c4', 'c5'].some(k => typeof pesos[k] !== 'number')) throw err(400, 'pesos inválidos');
    await db.prepare('INSERT OR REPLACE INTO perfiles (nombre, pesos, autor, ts) VALUES (?, ?, ?, ?)')
      .bind(nombre, JSON.stringify(pesos), autor, ts).run();
    return json({ ok: true, ts });
  }
  if (recurso === 'proyecto' && req.method === 'PUT') {
    id(a); const { feature } = await cuerpo(req);
    if (feature?.type !== 'Feature' || !/Polygon$/.test(feature?.geometry?.type || '')) throw err(400, 'feature inválido');
    await db.prepare('INSERT OR REPLACE INTO proyectos (pid, feature, autor, ts, borrado) VALUES (?, ?, ?, ?, 0)')
      .bind(a, JSON.stringify(feature), autor, ts).run();
    return json({ ok: true, ts });
  }
  if (recurso === 'proyecto' && req.method === 'DELETE') {
    id(a);
    await db.prepare('UPDATE proyectos SET borrado = 1, autor = ?, ts = ? WHERE pid = ?').bind(autor, ts, a).run();
    return json({ ok: true, ts });
  }
  throw err(404, 'ruta desconocida');
}

async function autorizar(req, env) {
  const codigo = req.headers.get('X-Equipo') || '';
  if (!env.EQUIPO_SHA256) throw err(503, 'falta configurar EQUIPO_SHA256');
  const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codigo)))]
    .map(x => x.toString(16).padStart(2, '0')).join('');
  if (!codigo || h !== env.EQUIPO_SHA256) throw err(401, 'código de equipo incorrecto');
}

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
