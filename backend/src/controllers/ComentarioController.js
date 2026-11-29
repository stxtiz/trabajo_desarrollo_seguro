'use strict';

const ComentarioModel = require('../models/ComentarioModel');
const RestauranteModel = require('../models/RestauranteModel');
const AuditoriaModel = require('../models/AuditoriaModel');
const JsonView = require('../views/JsonView');
const { validateComentarioText } = require('../middlewares/inputValidator');
const { encodeRef, decodeRef } = require('../utils/cryptoUtils');

function formatPublicComment(row) {
  return {
    comentarioToken: encodeRef('com', row.id),
    usuario: row.usuario,
    comentario: row.comentario,
    creado: row.creado
  };
}

class ComentarioController {
  /**
   * POST /api/v1/comentarios
   * Crea un comentario asociado al restaurante activo y al usuario autenticado (ASVS v5.0 V1.2.4, V2 & V8)
   */
  static async crearComentario(req, res, next) {
    try {
      const idRestaurante = req.restauranteId;
      const comentarioTexto = validateComentarioText(req.body?.comentario);
      const usuarioSesion = req.session?.nombre_usuario;
      const usuarioId = req.session?.usuario_id || null;

      if (!idRestaurante || !comentarioTexto) {
        return JsonView.error(res, 'Datos de comentario inválidos.', 400, 'INVALID_COMMENT_DATA');
      }

      const restaurante = await RestauranteModel.obtenerPorId(idRestaurante);
      if (!restaurante) {
        return JsonView.error(res, 'El restaurante no existe.', 404, 'RESTAURANT_NOT_FOUND');
      }

      const nuevoComentario = await ComentarioModel.crear({
        usuario: usuarioSesion,
        comentario: comentarioTexto,
        idRestaurante,
        usuarioId
      });

      await AuditoriaModel.registrar({
        evento: 'COMMENT_CREATED',
        severidad: 'INFO',
        usuarioId,
        ipAddress: req.ip || '0.0.0.0',
        requestId: res.locals.requestId,
        detalles: { idRestaurante, comentarioId: nuevoComentario.id }
      });

      return JsonView.success(
        res,
        {
          comentario: formatPublicComment(nuevoComentario)
        },
        201
      );
    } catch (err) {
      return next(err);
    }
  }

  /**
   * GET /api/v1/comentarios/:comentarioToken
   * Verifica autorización horizontal por propietario del recurso (OWASP ASVS v5.0 V8.2.1 / V8.2.2)
   */
  static async obtenerComentarioPropio(req, res, next) {
    try {
      const idComentario = decodeRef('com', req.params.comentarioToken);
      if (!idComentario) {
        return JsonView.error(res, 'Token de comentario inválido.', 400, 'INVALID_COMMENT_TOKEN');
      }

      const comentario = await ComentarioModel.obtenerPorId(idComentario);
      if (!comentario) {
        return JsonView.error(res, 'El comentario no existe.', 404, 'COMMENT_NOT_FOUND');
      }

      const esAdmin = req.session?.rol === 'admin';
      const esPropietario =
        comentario.usuario_id !== null &&
        comentario.usuario_id !== undefined &&
        Number(comentario.usuario_id) === Number(req.session?.usuario_id);

      if (!esAdmin && !esPropietario) {
        await AuditoriaModel.registrar({
          evento: 'AUTHZ_OBJECT_OWNER_DENIED',
          severidad: 'WARN',
          usuarioId: req.session?.usuario_id || null,
          ipAddress: req.ip || '0.0.0.0',
          requestId: res.locals.requestId,
          detalles: { path: req.originalUrl, method: req.method }
        });
        return JsonView.error(res, 'No tiene permisos para acceder a este comentario.', 403, 'FORBIDDEN_NOT_OWNER');
      }

      return JsonView.success(res, {
        comentario: formatPublicComment(comentario)
      });
    } catch (err) {
      return next(err);
    }
  }

  /**
   * DELETE /api/v1/comentarios/:comentarioToken
   * Elimina un comentario verificando propiedad horizontal del usuario (OWASP ASVS v5.0 V8.2.1 / V8.2.2)
   */
  static async eliminarComentarioPropio(req, res, next) {
    try {
      const idComentario = decodeRef('com', req.params.comentarioToken);
      if (!idComentario) {
        return JsonView.error(res, 'Token de comentario inválido.', 400, 'INVALID_COMMENT_TOKEN');
      }

      const comentario = await ComentarioModel.obtenerPorId(idComentario);
      if (!comentario) {
        return JsonView.error(res, 'El comentario no existe.', 404, 'COMMENT_NOT_FOUND');
      }

      const esAdmin = req.session?.rol === 'admin';
      const esPropietario =
        comentario.usuario_id !== null &&
        comentario.usuario_id !== undefined &&
        Number(comentario.usuario_id) === Number(req.session?.usuario_id);

      if (!esAdmin && !esPropietario) {
        await AuditoriaModel.registrar({
          evento: 'AUTHZ_OBJECT_OWNER_DENIED',
          severidad: 'WARN',
          usuarioId: req.session?.usuario_id || null,
          ipAddress: req.ip || '0.0.0.0',
          requestId: res.locals.requestId,
          detalles: { path: req.originalUrl, method: req.method }
        });
        return JsonView.error(res, 'No tiene permisos para eliminar este comentario.', 403, 'FORBIDDEN_NOT_OWNER');
      }

      await ComentarioModel.eliminarPorId(idComentario);

      await AuditoriaModel.registrar({
        evento: 'COMMENT_DELETED_BY_OWNER',
        severidad: 'INFO',
        usuarioId: req.session?.usuario_id || null,
        ipAddress: req.ip || '0.0.0.0',
        requestId: res.locals.requestId,
        detalles: { comentarioId: idComentario }
      });

      return JsonView.success(res, {
        mensaje: 'Comentario eliminado correctamente.'
      });
    } catch (err) {
      return next(err);
    }
  }
}

module.exports = ComentarioController;
