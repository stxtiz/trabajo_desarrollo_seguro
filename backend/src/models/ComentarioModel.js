'use strict';

const db = require('../config/database');

class ComentarioModel {
  static async listarPorRestaurante(idRestaurante) {
    const res = await db.query(
      `SELECT id, usuario, comentario, id_restaurante, creado
       FROM comentarios
       WHERE id_restaurante = $1
       ORDER BY id DESC
       LIMIT 100`,
      [idRestaurante]
    );
    return res.rows;
  }

  static async crear({ usuario, comentario, idRestaurante, usuarioId = null }) {
    const res = await db.query(
      `INSERT INTO comentarios (usuario, comentario, id_restaurante, usuario_id)
       VALUES ($1, $2, $3, $4)
       RETURNING id, usuario, usuario_id, comentario, id_restaurante, creado`,
      [usuario, comentario, idRestaurante, usuarioId]
    );
    return res.rows[0];
  }

  static async obtenerPorId(id) {
    const res = await db.query(
      `SELECT id, usuario, usuario_id, comentario, id_restaurante, creado
       FROM comentarios
       WHERE id = $1
       LIMIT 1`,
      [id]
    );
    return res.rows[0] || null;
  }

  static async eliminarPorId(id) {
    const res = await db.query(
      `DELETE FROM comentarios
       WHERE id = $1
       RETURNING id`,
      [id]
    );
    return res.rowCount > 0;
  }
}

module.exports = ComentarioModel;
