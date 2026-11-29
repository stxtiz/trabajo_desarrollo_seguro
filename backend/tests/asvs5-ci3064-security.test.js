'use strict';

/**
 * Suite de Pruebas de Seguridad OWASP ASVS v5.0.0 (CI3064 — Cuarta Entrega)
 * Cubre las 6 pruebas obligatorias definidas en la evaluación:
 *   1. Validación en el servidor (ASVS 2.2.2)
 *   2. Consultas seguras parametrizadas con apóstrofo (ASVS 1.2.4)
 *   3. Autorización horizontal mismo rol y vertical admin (ASVS V8: 8.2.1 / 8.2.2)
 *   4. Autenticación y ciclo de vida de sesión (ASVS V6 y V7: 6.3.1 / 7.2.1 / 7.3.1)
 *   5. Manejo controlado de errores sin fuga de trazas/secretos (ASVS 16.5.1)
 *   6. Registro anonimizado de eventos de login exitoso y fallido (ASVS 16.3.1)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { PassThrough } = require('node:stream');

const app = require('../src/app');
const db = require('../src/config/database');
const logger = require('../src/config/logger');
const { encodeRef, hashPassword, generateSecureToken } = require('../src/utils/cryptoUtils');
const SesionModel = require('../src/models/SesionModel');
const UsuarioModel = require('../src/models/UsuarioModel');
const RestauranteModel = require('../src/models/RestauranteModel');
const ComentarioModel = require('../src/models/ComentarioModel');
const AuditoriaModel = require('../src/models/AuditoriaModel');

function requestApp(method, path, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new PassThrough();
    socket.remoteAddress = '127.0.0.1';
    socket.encrypted = false;

    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = path;

    const rawBody = body !== null
      ? Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')
      : null;
    const normalizedHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
      normalizedHeaders[k.toLowerCase()] = v;
    }
    if (rawBody !== null) {
      normalizedHeaders['content-type'] = normalizedHeaders['content-type'] || 'application/json';
      normalizedHeaders['content-length'] = String(rawBody.length);
    }
    req.headers = normalizedHeaders;

    const res = new http.ServerResponse(req);
    const outSocket = new PassThrough();
    const chunks = [];
    outSocket.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    res.assignSocket(outSocket);

    res.on('finish', () => {
      const full = Buffer.concat(chunks).toString('utf8');
      const headerEnd = full.indexOf('\r\n\r\n');
      const bodyStr = headerEnd >= 0 ? full.slice(headerEnd + 4) : '';
      let json = null;
      try {
        json = JSON.parse(bodyStr);
      } catch {
        json = null;
      }
      const resHeaders = new Headers();
      const setCookies = [];
      for (const [k, v] of Object.entries(res.getHeaders())) {
        if (v !== undefined) {
          if (k.toLowerCase() === 'set-cookie') {
            const arr = Array.isArray(v) ? v : [String(v)];
            for (const c of arr) setCookies.push(c);
          }
          resHeaders.set(k, Array.isArray(v) ? v.join(', ') : String(v));
        }
      }
      resolve({ status: res.statusCode, headers: resHeaders, setCookies, text: bodyStr, json });
    });

    res.on('error', reject);
    app(req, res);

    if (rawBody !== null) {
      req.push(rawBody);
    }
    req.push(null);
  });
}

function extractSidCookie(setCookies) {
  for (const raw of setCookies || []) {
    const match = raw.match(/(?:__Host-)?pnk_sid=([^;]+)/);
    if (match) return match[1];
  }
  return null;
}

test('[ASVS 2.2.2] Validacion en el servidor: acepta rango permitido, rechaza fuera de rango y no persiste dato invalido', async (t) => {
  const origObtenerValida = SesionModel.obtenerValida;
  const origDbQuery = db.query;
  const origAuditoria = AuditoriaModel.registrar;

  const adminSid = '1'.repeat(64);
  const csrf = '2'.repeat(64);
  const inserts = [];

  SesionModel.obtenerValida = async (sid) => (sid === adminSid ? {
    sid: adminSid,
    usuario_id: 1,
    nombre_usuario: 'Administrador',
    rol: 'admin',
    restaurante_id: 1,
    csrf_token: csrf,
    carrito: {}
  } : null);

  AuditoriaModel.registrar = async () => {};

  db.query = async (sql, params) => {
    if (/FROM categorias/i.test(sql)) {
      return { rowCount: 1, rows: [{ id: 3 }] };
    }
    if (/INSERT INTO items/i.test(sql)) {
      inserts.push({ sql, params });
      return { rowCount: 1, rows: [{ id: 99 }] };
    }
    if (/FROM items i/i.test(sql)) {
      return {
        rowCount: 1,
        rows: [{
          id: 99,
          categorias_id: 3,
          categoria_nombre: 'Carnes',
          carta_id: 4,
          carta_nombre: 'Principales',
          restaurantes_id: 1,
          nombre: params ? 'Churrasco Italiano' : 'Churrasco Italiano',
          descripcion: 'Plato valido',
          observaciones: null,
          tiempo: '15 minutos',
          precio: 8900,
          puntuacion: 5,
          visible: true,
          destacado: false,
          orden: 1,
          foto: null,
          foto_data: null
        }]
      };
    }
    return { rowCount: 0, rows: [] };
  };

  t.after(() => {
    SesionModel.obtenerValida = origObtenerValida;
    db.query = origDbQuery;
    AuditoriaModel.registrar = origAuditoria;
  });

  const categoriaToken = encodeRef('cat', 3);

  // 1) Valor permitido: precio=8900 (>=0), puntuacion=5 (0..5) -> 201 y se persiste
  const okRes = await requestApp('POST', '/api/v1/admin/items', {
    headers: { Cookie: `pnk_sid=${adminSid}`, 'X-CSRF-Token': csrf },
    body: {
      categoriaToken,
      nombre: 'Churrasco Italiano',
      descripcion: 'Plato valido',
      tiempo: '15 minutos',
      precio: 8900,
      puntuacion: 5
    }
  });
  assert.equal(okRes.status, 201);
  assert.equal(okRes.json.ok, true);
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].params[5], 8900);

  // 2) Valor fuera de rango: precio negativo (-500) -> 400 y NO ejecuta INSERT
  const badPriceRes = await requestApp('POST', '/api/v1/admin/items', {
    headers: { Cookie: `pnk_sid=${adminSid}`, 'X-CSRF-Token': csrf },
    body: {
      categoriaToken,
      nombre: 'Plato Invalido',
      precio: -500,
      puntuacion: 4
    }
  });
  assert.equal(badPriceRes.status, 400);
  assert.equal(badPriceRes.json.ok, false);
  assert.equal(badPriceRes.json.error.code, 'INVALID_ITEM_DATA');
  assert.equal(inserts.length, 1);

  // 3) Valor fuera de rango: puntuacion=9 (maximo 5) -> 400 y NO ejecuta INSERT
  const badScoreRes = await requestApp('POST', '/api/v1/admin/items', {
    headers: { Cookie: `pnk_sid=${adminSid}`, 'X-CSRF-Token': csrf },
    body: {
      categoriaToken,
      nombre: 'Plato Puntaje Excesivo',
      precio: 4500,
      puntuacion: 9
    }
  });
  assert.equal(badScoreRes.status, 400);
  assert.equal(badScoreRes.json.error.code, 'INVALID_ITEM_DATA');
  assert.equal(inserts.length, 1);
});

test('[ASVS 1.2.4] Consultas seguras: ejecuta consulta parametrizada ($1..$4) con apostrofo legitimo sin concatenacion', async (t) => {
  const origObtenerValida = SesionModel.obtenerValida;
  const origObtenerRest = RestauranteModel.obtenerPorId;
  const origDbQuery = db.query;
  const origAuditoria = AuditoriaModel.registrar;

  const userSid = '3'.repeat(64);
  const csrf = '4'.repeat(64);
  const capturedQueries = [];

  SesionModel.obtenerValida = async (sid) => (sid === userSid ? {
    sid: userSid,
    usuario_id: 2,
    nombre_usuario: 'Alondra',
    rol: 'user',
    restaurante_id: 1,
    csrf_token: csrf,
    carrito: {}
  } : null);

  RestauranteModel.obtenerPorId = async (id) => ({ id, nombre: 'Africa Restobar' });
  AuditoriaModel.registrar = async () => {};

  db.query = async (sql, params) => {
    capturedQueries.push({ sql, params });
    return {
      rowCount: 1,
      rows: [{
        id: 50,
        usuario: params[0],
        comentario: params[1],
        id_restaurante: params[2],
        usuario_id: params[3],
        creado: '2026-11-29T15:00:00.000Z'
      }]
    };
  };

  t.after(() => {
    SesionModel.obtenerValida = origObtenerValida;
    RestauranteModel.obtenerPorId = origObtenerRest;
    db.query = origDbQuery;
    AuditoriaModel.registrar = origAuditoria;
  });

  const comentarioConApostrofo = "Excelente atencion en O'Higgins — Pisco Sour d'Casa";
  const res = await requestApp('POST', '/api/v1/comentarios', {
    headers: { Cookie: `pnk_sid=${userSid}`, 'X-CSRF-Token': csrf },
    body: { comentario: comentarioConApostrofo }
  });

  assert.equal(res.status, 201);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.data.comentario.comentario, comentarioConApostrofo);
  assert.equal(capturedQueries.length, 1);
  assert.match(capturedQueries[0].sql, /VALUES \(\$1, \$2, \$3, \$4\)/);
  assert.equal(capturedQueries[0].sql.includes("O'Higgins"), false);
  assert.deepEqual(capturedQueries[0].params, ['Alondra', comentarioConApostrofo, 1, 2]);
});

test('[ASVS V8 - 8.2.1 / 8.2.2] Autorizacion horizontal (dos cuentas rol user) y vertical (accion reservada a admin)', async (t) => {
  const origObtenerValida = SesionModel.obtenerValida;
  const origObtenerComentario = ComentarioModel.obtenerPorId;
  const origEliminarComentario = ComentarioModel.eliminarPorId;
  const origAuditoria = AuditoriaModel.registrar;

  const sidAlondra = '5'.repeat(64);
  const csrfAlondra = '6'.repeat(64);
  const sidCarlos = '7'.repeat(64);
  const csrfCarlos = '8'.repeat(64);
  const auditEvents = [];

  SesionModel.obtenerValida = async (sid) => {
    if (sid === sidAlondra) {
      return { sid: sidAlondra, usuario_id: 2, nombre_usuario: 'Alondra', rol: 'user', restaurante_id: 1, csrf_token: csrfAlondra, carrito: {} };
    }
    if (sid === sidCarlos) {
      return { sid: sidCarlos, usuario_id: 3, nombre_usuario: 'Carlos', rol: 'user', restaurante_id: 1, csrf_token: csrfCarlos, carrito: {} };
    }
    return null;
  };

  ComentarioModel.obtenerPorId = async (id) => (id === 101 ? {
    id: 101,
    usuario: 'Alondra',
    usuario_id: 2,
    comentario: 'Comentario privado de Alondra',
    id_restaurante: 1,
    creado: '2026-11-29T15:05:00.000Z'
  } : null);

  let deleted = false;
  ComentarioModel.eliminarPorId = async () => {
    deleted = true;
    return true;
  };

  AuditoriaModel.registrar = async (entry) => {
    auditEvents.push(entry);
  };

  t.after(() => {
    SesionModel.obtenerValida = origObtenerValida;
    ComentarioModel.obtenerPorId = origObtenerComentario;
    ComentarioModel.eliminarPorId = origEliminarComentario;
    AuditoriaModel.registrar = origAuditoria;
  });

  const alondraCommentToken = encodeRef('com', 101);

  // 1) Alondra (rol user) accede a su propio registro -> 200 OK
  const ownRead = await requestApp('GET', `/api/v1/comentarios/${alondraCommentToken}`, {
    headers: { Cookie: `pnk_sid=${sidAlondra}` }
  });
  assert.equal(ownRead.status, 200);
  assert.equal(ownRead.json.data.comentario.comentario, 'Comentario privado de Alondra');

  // 2) Carlos (mismo rol user) intenta leer registro de Alondra -> 403 FORBIDDEN_NOT_OWNER
  const crossRead = await requestApp('GET', `/api/v1/comentarios/${alondraCommentToken}`, {
    headers: { Cookie: `pnk_sid=${sidCarlos}` }
  });
  assert.equal(crossRead.status, 403);
  assert.equal(crossRead.json.error.code, 'FORBIDDEN_NOT_OWNER');

  // 3) Carlos (mismo rol user) intenta eliminar registro de Alondra -> 403 FORBIDDEN_NOT_OWNER
  const crossDelete = await requestApp('DELETE', `/api/v1/comentarios/${alondraCommentToken}`, {
    headers: { Cookie: `pnk_sid=${sidCarlos}`, 'X-CSRF-Token': csrfCarlos }
  });
  assert.equal(crossDelete.status, 403);
  assert.equal(crossDelete.json.error.code, 'FORBIDDEN_NOT_OWNER');
  assert.equal(deleted, false);
  assert.ok(auditEvents.some((e) => e.evento === 'AUTHZ_OBJECT_OWNER_DENIED' && e.usuarioId === 3));

  // 4) Carlos (rol user) intenta accion reservada al rol admin -> 403 FORBIDDEN_ADMIN_ONLY
  const userAdminToken = encodeRef('usr', 2);
  const verticalRes = await requestApp('DELETE', `/api/v1/admin/usuarios/${userAdminToken}`, {
    headers: { Cookie: `pnk_sid=${sidCarlos}`, 'X-CSRF-Token': csrfCarlos }
  });
  assert.equal(verticalRes.status, 403);
  assert.equal(verticalRes.json.error.code, 'FORBIDDEN_ADMIN_ONLY');
  assert.ok(auditEvents.some((e) => e.evento === 'AUTHZ_ADMIN_DENIED' && e.usuarioId === 3));
});

test('[ASVS V6 y V7 - 6.3.1 / 7.2.1 / 7.3.1] Ciclo de sesion: antes de login (403), durante sesion (201) y tras logout (403)', async (t) => {
  const origCrear = SesionModel.crear;
  const origObtenerValida = SesionModel.obtenerValida;
  const origRotar = SesionModel.rotarEnLogin;
  const origEliminar = SesionModel.eliminar;
  const origBuscarEmail = UsuarioModel.buscarPorEmail;
  const origLoginExitoso = UsuarioModel.registrarLoginExitoso;
  const origObtenerRest = RestauranteModel.obtenerPorId;
  const origCrearComentario = ComentarioModel.crear;
  const origAuditoria = AuditoriaModel.registrar;

  const passwordPlain = 'AlondraSegur0!2026#PNK';
  const passwordHash = await hashPassword(passwordPlain);
  const sessionStore = new Map();

  SesionModel.crear = async ({ usuarioId = null, nombreUsuario = null, restauranteId = 1, carrito = {} }) => {
    const sid = generateSecureToken(32);
    const csrf_token = generateSecureToken(32);
    const s = { sid, usuario_id: usuarioId, nombre_usuario: nombreUsuario, rol: usuarioId ? 'user' : null, restaurante_id: restauranteId, csrf_token, carrito };
    sessionStore.set(sid, s);
    return s;
  };
  SesionModel.obtenerValida = async (sid) => sessionStore.get(sid) || null;
  SesionModel.rotarEnLogin = async (oldSid, opts) => {
    if (oldSid) sessionStore.delete(oldSid);
    return SesionModel.crear(opts);
  };
  SesionModel.eliminar = async (sid) => {
    sessionStore.delete(sid);
  };

  UsuarioModel.buscarPorEmail = async (email) => (email === 'alondra@gmail.com' ? {
    id: 2,
    nombre: 'Alondra',
    email: 'alondra@gmail.com',
    password: passwordHash,
    rol: 'user',
    estado: '1',
    intentos_fallidos: 0,
    bloqueado_hasta: null
  } : null);
  UsuarioModel.registrarLoginExitoso = async () => {};
  RestauranteModel.obtenerPorId = async (id) => ({ id, nombre: 'Africa Restobar' });
  ComentarioModel.crear = async ({ usuario, comentario, idRestaurante, usuarioId }) => ({
    id: 201, usuario, comentario, id_restaurante: idRestaurante, usuario_id: usuarioId, creado: '2026-11-29T15:10:00Z'
  });
  AuditoriaModel.registrar = async () => {};

  t.after(() => {
    SesionModel.crear = origCrear;
    SesionModel.obtenerValida = origObtenerValida;
    SesionModel.rotarEnLogin = origRotar;
    SesionModel.eliminar = origEliminar;
    UsuarioModel.buscarPorEmail = origBuscarEmail;
    UsuarioModel.registrarLoginExitoso = origLoginExitoso;
    RestauranteModel.obtenerPorId = origObtenerRest;
    ComentarioModel.crear = origCrearComentario;
    AuditoriaModel.registrar = origAuditoria;
  });

  // 1) Obtener sesion anonima inicial
  const anonSession = await requestApp('GET', '/api/v1/auth/session');
  assert.equal(anonSession.status, 200);
  assert.equal(anonSession.json.data.autenticado, false);
  const anonSid = extractSidCookie(anonSession.setCookies);
  const anonCsrf = anonSession.json.data.csrfToken;
  assert.ok(anonSid);

  // 2) Antes de iniciar sesion -> operacion protegida rechazada (403 AUTH_REQUIRED)
  const beforeLogin = await requestApp('POST', '/api/v1/comentarios', {
    headers: { Cookie: `pnk_sid=${anonSid}`, 'X-CSRF-Token': anonCsrf },
    body: { comentario: 'Intento sin autenticar' }
  });
  assert.equal(beforeLogin.status, 403);
  assert.equal(beforeLogin.json.error.code, 'AUTH_REQUIRED');

  // 3) Inicio de sesion -> rota sid y csrf_token
  const loginRes = await requestApp('POST', '/api/v1/auth/login', {
    headers: { Cookie: `pnk_sid=${anonSid}`, 'X-CSRF-Token': anonCsrf },
    body: { email: 'alondra@gmail.com', password: passwordPlain }
  });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.json.data.autenticado, true);
  const authSid = extractSidCookie(loginRes.setCookies);
  const authCsrf = loginRes.json.data.csrfToken;
  assert.ok(authSid && authSid !== anonSid);

  // 4) Durante la sesion -> operacion protegida permitida (201)
  const duringSession = await requestApp('POST', '/api/v1/comentarios', {
    headers: { Cookie: `pnk_sid=${authSid}`, 'X-CSRF-Token': authCsrf },
    body: { comentario: 'Comentario valido autenticado' }
  });
  assert.equal(duringSession.status, 201);

  // 5) Cerrar sesion -> invalida authSid en PostgreSQL/servidor
  const logoutRes = await requestApp('POST', '/api/v1/auth/logout', {
    headers: { Cookie: `pnk_sid=${authSid}`, 'X-CSRF-Token': authCsrf }
  });
  assert.equal(logoutRes.status, 200);
  assert.equal(logoutRes.json.data.autenticado, false);

  // 6) Tras cerrar sesion -> reuso de authSid anterior queda bloqueado (403 AUTH_REQUIRED)
  const afterLogout = await requestApp('POST', '/api/v1/comentarios', {
    headers: { Cookie: `pnk_sid=${authSid}`, 'X-CSRF-Token': authCsrf },
    body: { comentario: 'Reuso de token tras logout' }
  });
  assert.equal(afterLogout.status, 403);
  assert.equal(afterLogout.json.error.code, 'AUTH_REQUIRED');
});

test('[ASVS 16.5.1] Manejo de errores: fallo simulado de BD responde 500 controlado sin filtrar trazas ni credenciales', async (t) => {
  const origObtenerValida = SesionModel.obtenerValida;
  const origDbQuery = db.query;
  const origStderrWrite = process.stderr.write;

  SesionModel.obtenerValida = async () => ({
    sid: '9'.repeat(64),
    usuario_id: null,
    nombre_usuario: null,
    rol: null,
    restaurante_id: 1,
    csrf_token: 'a'.repeat(64),
    carrito: {}
  });

  db.query = async () => {
    throw new Error('FATAL: connection failed to postgres://pnk_prod_user:SuperSecretDbPass!@10.20.11.25:5432/pnk_security');
  };

  const capturedStderr = [];
  process.stderr.write = (chunk, encoding, cb) => {
    capturedStderr.push(String(chunk));
    if (typeof encoding === 'function') encoding();
    else if (typeof cb === 'function') cb();
    return true;
  };

  t.after(() => {
    SesionModel.obtenerValida = origObtenerValida;
    db.query = origDbQuery;
    process.stderr.write = origStderrWrite;
  });

  const res = await requestApp('GET', '/api/v1/restaurantes', {
    headers: { Cookie: `pnk_sid=${'9'.repeat(64)}` }
  });

  assert.equal(res.status, 500);
  assert.equal(res.json.ok, false);
  assert.equal(res.json.error.code, 'INTERNAL_ERROR');
  assert.ok(res.json.requestId);
  assert.equal(res.text.includes('SuperSecretDbPass!'), false);
  assert.equal(res.text.includes('10.20.11.25'), false);
  assert.equal(res.text.includes('postgres://'), false);
  assert.equal(res.text.includes('at '), false);
  assert.ok(capturedStderr.some((line) => line.includes('UNHANDLED_API_ERROR')));
});

test('[ASVS 16.3.1] Registro de eventos: registra login exitoso y fallido en formato estructurado sin revelar secretos', async (t) => {
  const origCrear = SesionModel.crear;
  const origObtenerValida = SesionModel.obtenerValida;
  const origRotar = SesionModel.rotarEnLogin;
  const origBuscarEmail = UsuarioModel.buscarPorEmail;
  const origIntentoFallido = UsuarioModel.registrarIntentoFallido;
  const origLoginExitoso = UsuarioModel.registrarLoginExitoso;
  const origDbQuery = db.query;
  const origStdoutWrite = process.stdout.write;
  const origStderrWrite = process.stderr.write;

  const validPass = 'CarlosSegur0!2026#PNK';
  const wrongPass = 'ClaveEquivocada!999';
  const validHash = await hashPassword(validPass);
  const sessionStore = new Map();

  SesionModel.crear = async ({ usuarioId = null, nombreUsuario = null, restauranteId = 1 }) => {
    const sid = generateSecureToken(32);
    const csrf_token = generateSecureToken(32);
    const s = { sid, usuario_id: usuarioId, nombre_usuario: nombreUsuario, rol: usuarioId ? 'user' : null, restaurante_id: restauranteId, csrf_token, carrito: {} };
    sessionStore.set(sid, s);
    return s;
  };
  SesionModel.obtenerValida = async (sid) => sessionStore.get(sid) || null;
  SesionModel.rotarEnLogin = async (_oldSid, opts) => SesionModel.crear(opts);
  UsuarioModel.buscarPorEmail = async (email) => (email === 'carlos@gmail.com' ? {
    id: 3,
    nombre: 'Carlos',
    email: 'carlos@gmail.com',
    password: validHash,
    rol: 'user',
    estado: '1',
    intentos_fallidos: 0,
    bloqueado_hasta: null
  } : null);
  UsuarioModel.registrarIntentoFallido = async () => {};
  UsuarioModel.registrarLoginExitoso = async () => {};
  db.query = async () => ({ rowCount: 1, rows: [] });

  const logEntries = [];
  const captureLine = (chunk, encoding, cb) => {
    const txt = String(chunk).trim();
    for (const line of txt.split('\n')) {
      try {
        logEntries.push(JSON.parse(line));
      } catch {
        // Ignorar lineas no JSON si existieran
      }
    }
    if (typeof encoding === 'function') encoding();
    else if (typeof cb === 'function') cb();
    return true;
  };
  process.stdout.write = captureLine;
  process.stderr.write = captureLine;

  t.after(() => {
    SesionModel.crear = origCrear;
    SesionModel.obtenerValida = origObtenerValida;
    SesionModel.rotarEnLogin = origRotar;
    UsuarioModel.buscarPorEmail = origBuscarEmail;
    UsuarioModel.registrarIntentoFallido = origIntentoFallido;
    UsuarioModel.registrarLoginExitoso = origLoginExitoso;
    db.query = origDbQuery;
    process.stdout.write = origStdoutWrite;
    process.stderr.write = origStderrWrite;
  });

  const sessRes = await requestApp('GET', '/api/v1/auth/session');
  const sid = extractSidCookie(sessRes.setCookies);
  const csrf = sessRes.json.data.csrfToken;

  // 1) Intento de login fallido
  const failRes = await requestApp('POST', '/api/v1/auth/login', {
    headers: { Cookie: `pnk_sid=${sid}`, 'X-CSRF-Token': csrf },
    body: { email: 'carlos@gmail.com', password: wrongPass }
  });
  assert.equal(failRes.status, 401);

  // 2) Intento de login exitoso
  const okRes = await requestApp('POST', '/api/v1/auth/login', {
    headers: { Cookie: `pnk_sid=${sid}`, 'X-CSRF-Token': csrf },
    body: { email: 'carlos@gmail.com', password: validPass }
  });
  assert.equal(okRes.status, 200);

  // 3) Verificar redaccion automatica de secretos en logger
  logger.security('TEST_SECRET_REDACTION', { password: validPass, token: 'secret-token-xyz' });

  const failEvent = logEntries.find((e) => e.event === 'AUTH_LOGIN_FAILED');
  const successEvent = logEntries.find((e) => e.event === 'AUTH_LOGIN_SUCCESS');
  const redactionEvent = logEntries.find((e) => e.event === 'TEST_SECRET_REDACTION');

  assert.ok(failEvent, 'Debe registrar AUTH_LOGIN_FAILED');
  assert.equal(failEvent.severidad, 'WARN');
  assert.ok(failEvent.timestamp && failEvent.requestId);

  assert.ok(successEvent, 'Debe registrar AUTH_LOGIN_SUCCESS');
  assert.equal(successEvent.severidad, 'INFO');
  assert.ok(successEvent.timestamp && successEvent.requestId);

  assert.equal(redactionEvent.password, '[REDACTED_ASVS5]');
  assert.equal(redactionEvent.token, '[REDACTED_ASVS5]');

  const serializedAll = JSON.stringify(logEntries);
  assert.equal(serializedAll.includes(validPass), false);
  assert.equal(serializedAll.includes(wrongPass), false);
});
