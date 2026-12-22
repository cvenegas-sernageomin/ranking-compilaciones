// Estado del equipo: remoto (Worker + D1) si hay código de equipo; si no, solo en este navegador.
// Lo remoto manda; lo local sirve de copia offline y de cola de cambios pendientes.

const K_CONF = 'rankcomp.conf', K_ESTADO = 'rankcomp.estado', K_COLA = 'rankcomp.cola';
const leer = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const guardar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* modo privado */ } };

export const API_DEFECTO = location.hostname.endsWith('github.io')
  ? 'https://ranking-compilaciones-api.geologiadechile.workers.dev'
  : 'http://127.0.0.1:8801';

export function conf() { return { api: API_DEFECTO, equipo: '', autor: '', ...leer(K_CONF, {}) }; }
export function fijarConf(c) { guardar(K_CONF, { ...conf(), ...c }); }

const vacio = () => ({ ajustes: [], antecedentes: [], descartes: [], perfiles: [], proyectos: [], rankings: [], bitacora: [] });
let estado = { ...vacio(), ...leer(K_ESTADO, {}) };
export const actual = () => estado;

/** Quién soy: en modo local, todo permitido (nada se comparte). */
export const yo = () => (conf().equipo && estado.yo) ? estado.yo : { rol: 'jefe', nombre: conf().autor || '', pids: '*', local: !conf().equipo };
export const esJefe = () => yo().rol === 'jefe';
export const puede = (pid) => esJefe() || (Array.isArray(yo().pids) && yo().pids.includes(pid));

const ESPERA_MS = 15000;
async function llamar(metodo, ruta, cuerpo) {
  const c = conf();
  if (!c.equipo) throw Object.assign(new Error('sin código de equipo'), { local: true });
  const r = await fetch(c.api + ruta, {
    method: metodo,
    headers: { 'content-type': 'application/json', 'X-Equipo': c.equipo, 'X-Autor': c.autor || '' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    signal: AbortSignal.timeout(ESPERA_MS),          // si el servidor no responde, cuenta como «sin conexión»
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
  return j;
}

/** Trae el estado del servidor (y antes vacía la cola de cambios hechos sin conexión). */
let enCurso = null;                                  // una a la vez: dos vaciados simultáneos repetirían o perderían cambios
export const sincronizar = () => (enCurso ??= sincronizarYa().finally(() => { enCurso = null; }));
async function sincronizarYa() {
  const c = conf();
  if (!c.equipo) { delete estado.yo; return { modo: 'local' }; }
  const cola = leer(K_COLA, []);
  const quedan = [];
  let rechazados = 0;
  for (const op of cola) {
    try { await llamar(op.m, op.r, op.b); } catch (e) {
      // 401 = el código no sirve (mal escrito o revocado): los cambios esperan un código válido, no se botan
      if (!e.status || e.status >= 500 || e.status === 401) quedan.push(op); else rechazados++;
    }
  }
  guardar(K_COLA, [...quedan, ...leer(K_COLA, []).slice(cola.length)]);   // + lo que se encoló mientras tanto
  estado = { ...vacio(), ...await llamar('GET', '/v1/estado') };
  guardar(K_ESTADO, estado);
  return { modo: 'equipo', pendientes: quedan.length, rechazados };
}

// Aplica el cambio localmente al tiro y lo manda (o lo encola si no hay red).
// Si el servidor lo rechaza (4xx), se deshace en la copia local: no queda a la vista un valor que no se guardó.
// Estados que se avisan a la app (evento 'rankcomp-cambio'): pendiente → guardado | encolado | rechazado.
const avisarCambio = (fase, extra = {}) => dispatchEvent(new CustomEvent('rankcomp-cambio', { detail: { fase, ...extra } }));
async function cambio(m, r, b, aplicar) {
  const previo = structuredClone(estado), vigente = estado;
  aplicar(estado); guardar(K_ESTADO, estado);
  if (!conf().equipo) return 'local';
  avisarCambio('pendiente');
  try { await llamar(m, r, b); refrescarLuego(); avisarCambio('guardado'); return 'ok'; }
  catch (e) {
    if (e.status && e.status < 500) {                     // error de datos, permiso o código: deshacer y avisar
      if (estado === vigente) { estado = previo; guardar(K_ESTADO, estado); }   // si entretanto llegó el estado del servidor, ese manda
      e.revertido = true; avisarCambio('rechazado', { mensaje: e.message, status: e.status });
      dispatchEvent(new Event('rankcomp-estado'));
      refrescarLuego();
      throw e;
    }
    const cola = leer(K_COLA, []); cola.push({ m, r, b }); guardar(K_COLA, cola);
    avisarCambio('encolado'); return 'encolado';
  }
}
// Tras un cambio, vuelve a leer el estado (trae la bitácora y lo que hicieron otros) y avisa a la app.
let tRefresco = null;
function refrescarLuego() {
  clearTimeout(tRefresco);
  tRefresco = setTimeout(() => sincronizar().then(() => dispatchEvent(new Event('rankcomp-estado'))).catch(() => {}), 1200);
}
const ts = () => new Date().toISOString();
const autor = () => conf().autor || '';

export const fijarAjuste = (pid, clave, valor) => cambio('PUT', `/v1/ajuste/${enc(pid)}/${clave}`, { valor }, (s) => {
  s.ajustes = s.ajustes.filter(a => !(a.pid === pid && a.clave === clave));
  s.ajustes.push({ pid, clave, valor: JSON.stringify(valor), autor: autor(), ts: ts() });
});
export const agregarAntecedente = (pid, id, datos) => cambio('POST', `/v1/antecedente/${enc(pid)}`, { id, datos }, (s) => {
  s.antecedentes = s.antecedentes.filter(a => a.id !== id);
  s.antecedentes.push({ id, pid, datos, autor: autor(), ts: ts() });
});
export const borrarAntecedente = (id) => cambio('DELETE', `/v1/antecedente/${enc(id)}`, null, (s) => {
  s.antecedentes = s.antecedentes.filter(a => a.id !== id);
});
export const fijarDescarte = (pid, ref, activo, motivo = '', cita = '') => cambio('PUT', `/v1/descarte/${enc(pid)}/${enc(ref)}`, { activo, motivo, cita }, (s) => {
  s.descartes = s.descartes.filter(d => !(d.pid === pid && d.ref === ref));
  if (activo) s.descartes.push({ pid, ref, motivo, autor: autor(), ts: ts() });
});
export const guardarPerfil = (nombre, pesos) => cambio('PUT', `/v1/perfil/${enc(nombre)}`, { pesos }, (s) => {
  s.perfiles = s.perfiles.filter(p => p.nombre !== nombre);
  s.perfiles.push({ nombre, pesos, autor: autor(), ts: ts() });
});
export const guardarProyecto = (pid, feature) => cambio('PUT', `/v1/proyecto/${enc(pid)}`, { feature }, (s) => {
  s.proyectos = s.proyectos.filter(p => p.pid !== pid);
  s.proyectos.push({ pid, feature, autor: autor(), ts: ts() });
});
export const borrarProyecto = (pid) => cambio('DELETE', `/v1/proyecto/${enc(pid)}`, null, (s) => {
  s.proyectos = s.proyectos.filter(p => p.pid !== pid);
});
const enc = encodeURIComponent;

// --- solo con conexión (no se encolan): rankings congelados, accesos y bitácora
export async function congelarRanking(r) {
  if (!conf().equipo) {        // modo local: queda en este navegador
    estado.rankings.unshift({ ...r, id: `k-local-${Date.now().toString(36)}`, autor: autor(), ts: ts() }); guardar(K_ESTADO, estado); return;
  }
  await llamar('POST', '/v1/ranking', r); await sincronizar();
}
export async function borrarRanking(id) {
  if (!conf().equipo) { estado.rankings = estado.rankings.filter(r => r.id !== id); guardar(K_ESTADO, estado); return; }
  await llamar('DELETE', `/v1/ranking/${enc(id)}`); await sincronizar();
}
export const listarAccesos = async () => (await llamar('GET', '/v1/accesos')).accesos;
export const crearAcceso = (nombre, pids) => llamar('POST', '/v1/acceso', { nombre, pids });
export const revocarAcceso = (id) => llamar('DELETE', `/v1/acceso/${enc(id)}`);
export const bitacoraMas = async (antes, pid) => (await llamar('GET', `/v1/bitacora?antes=${antes}${pid ? `&pid=${enc(pid)}` : ''}`)).bitacora;

/** Lo del equipo para un proyecto, en la forma que espera evaluarProyecto(). */
export function extraDe(pid) {
  const aj = Object.fromEntries(estado.ajustes.filter(a => a.pid === pid).map(a => [a.clave, JSON.parse(a.valor)]));
  return {
    ...aj,
    descartadas: estado.descartes.filter(d => d.pid === pid).map(d => d.ref),
    manuales: estado.antecedentes.filter(a => a.pid === pid).map(a => ({ ...a.datos, _id: a.id, autorFicha: a.autor })),
  };
}
