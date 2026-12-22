// Sincronización en modo equipo contra un servidor simulado (fetch falso). Auditoría A2:
// un cambio que el servidor rechaza (4xx) no debe quedar a la vista en la copia local.
import test from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
globalThis.location = { hostname: 'localhost' };
const eventos = [];
globalThis.addEventListener ??= () => {};
globalThis.dispatchEvent = (e) => { eventos.push(e.type === 'rankcomp-cambio' ? e.detail.fase : e.type); return true; };
globalThis.CustomEvent ??= class extends Event { constructor(t, o) { super(t); this.detail = o?.detail; } };

let respuesta = { status: 200, body: {} };
const estadoServidor = { ajustes: [], antecedentes: [], descartes: [], perfiles: [], proyectos: [], rankings: [], bitacora: [] };
globalThis.fetch = async (url, op) => {
  const r = op.method === 'GET' ? { status: 200, body: estadoServidor } : respuesta;
  return { ok: r.status < 400, status: r.status, json: async () => r.body };
};

const A = await import('../app/almacen.js');
A.fijarConf({ equipo: 'codigo-prueba', autor: 'Prueba' });

test('4xx: el ajuste rechazado se deshace en la copia local y en localStorage', async () => {
  respuesta = { status: 403, body: { error: 'proyecto ajeno' } };
  eventos.length = 0;
  await assert.rejects(A.fijarAjuste('ollague', 'escala', 250000), e => e.status === 403 && e.revertido === true);
  assert.equal(A.actual().ajustes.length, 0);
  assert.equal(JSON.parse(mem.get('rankcomp.estado')).ajustes.length, 0);
  assert.deepEqual(eventos.filter(x => x !== 'rankcomp-estado'), ['pendiente', 'rechazado']);
  assert.equal(JSON.parse(mem.get('rankcomp.cola') ?? '[]').length, 0);   // tampoco se encola
});

test('5xx: el cambio queda local y en cola (no se pierde sin conexión)', async () => {
  respuesta = { status: 503, body: {} };
  eventos.length = 0;
  assert.equal(await A.fijarAjuste('ollague', 'conflictos', 2), 'encolado');
  assert.equal(A.actual().ajustes.length, 1);
  assert.equal(JSON.parse(mem.get('rankcomp.cola')).length, 1);
  assert.deepEqual(eventos, ['pendiente', 'encolado']);
});

test('200: el cambio queda y se avisa «guardado»', async () => {
  respuesta = { status: 200, body: { ok: true } };
  eventos.length = 0;
  assert.equal(await A.fijarDescarte('ollague', 'r123', true, 'duplicado'), 'ok');
  assert.ok(A.actual().descartes.some(d => d.ref === 'r123'));
  assert.deepEqual(eventos, ['pendiente', 'guardado']);
});

test('código incorrecto (401) al reconectar: los cambios en cola no se pierden; un 403 sí sale y se avisa', async () => {
  const op = (r) => ({ m: 'PUT', r, b: {} });
  mem.set('rankcomp.cola', JSON.stringify([op('/v1/a')]));
  respuesta = { status: 401, body: {} };
  await A.sincronizar();
  assert.equal(JSON.parse(mem.get('rankcomp.cola')).length, 1);
  respuesta = { status: 403, body: {} };
  const r = await A.sincronizar();
  assert.equal(JSON.parse(mem.get('rankcomp.cola')).length, 0);
  assert.equal(r.rechazados, 1);
});

test('lo que se encola mientras se vacía la cola se conserva', async () => {
  mem.set('rankcomp.cola', JSON.stringify([{ m: 'PUT', r: '/v1/a', b: {} }]));
  respuesta = { status: 200, body: {} };
  const original = globalThis.fetch;
  globalThis.fetch = async (u, o) => {
    if (o.method === 'PUT') mem.set('rankcomp.cola', JSON.stringify([...JSON.parse(mem.get('rankcomp.cola')), { m: 'PUT', r: '/v1/b', b: {} }]));
    return original(u, o);
  };
  await A.sincronizar(); globalThis.fetch = original;
  assert.deepEqual(JSON.parse(mem.get('rankcomp.cola')).map(o => o.r), ['/v1/b']);
});
