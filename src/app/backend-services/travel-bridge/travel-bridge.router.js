/**
 * ==============================================================================
 * PUENTE AUDIOPHOTO → TRAVEL (/api/travel-bridge)
 * ------------------------------------------------------------------------------
 * Endpoints NUEVOS. No modifican /import-tracking: reenvían el paquete a ese
 * endpoint (reutilizando toda su lógica) y guardan un registro por rutaId para
 * evitar importar la misma ruta dos veces.
 *
 *   GET  /api/travel-bridge/ping    → comprueba que el servidor es Travel
 *   POST /api/travel-bridge/import  → recibe el paquete de AudioPhoto
 * ==============================================================================
 */

const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const router = express.Router();

const VERSION = 1;
// src/app/backend-services/travel-bridge → raíz del proyecto → uploads
const UPLOADS_DIR = path.resolve(__dirname, '..', '..', '..', '..', 'uploads');
const STAGING_DIR = path.join(UPLOADS_DIR, 'travel-bridge-staging');
const REGISTRO_PATH = path.join(UPLOADS_DIR, 'travel-bridge', 'registro.json');
const IMPORT_URL = process.env.TRAVEL_BRIDGE_IMPORT_URL || 'http://127.0.0.1:3000/import-tracking';
// Copia íntegra de cada paquete de AudioPhoto (todos sus ficheros), por actividad
const EXTRAS_DIR = path.join(UPLOADS_DIR, 'travel-bridge', 'actividades');
// Misma base de datos que usa el módulo de salud (viajes.db en la raíz)
const DB_PATH = path.resolve(__dirname, '..', '..', '..', '..', 'viajes.db');

function leerJsonSeguro(ruta) {
  try {
    return JSON.parse(fs.readFileSync(ruta, 'utf8'));
  } catch {
    return null;
  }
}

// Ruta relativa segura dentro de la carpeta de la actividad (sin ".." ni rutas absolutas)
function rutaRelativaSegura(nombre) {
  return String(nombre || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(p => p && p !== '.' && p !== '..')
    .join('/');
}

// El cliente envía cada nombre como encodeURIComponent(rutaRelativa), porque multer
// elimina las carpetas de los nombres de fichero. Aquí se recupera la ruta real.
function nombreDecodificado(nombre) {
  try {
    return decodeURIComponent(String(nombre || ''));
  } catch {
    return String(nombre || '');
  }
}

// Guarda una copia íntegra de todos los ficheros recibidos para poder verla después
function guardarCopiaCompleta(files, actividadId) {
  const destino = path.join(EXTRAS_DIR, String(actividadId));
  for (const f of files) {
    const rel = rutaRelativaSegura(nombreDecodificado(f.originalname));
    if (!rel) continue;
    const ruta = path.join(destino, rel);
    fs.mkdirSync(path.dirname(ruta), { recursive: true });
    fs.copyFileSync(f.path, ruta);
  }
  return destino;
}

// Inserta el resumen de salud (esquema v2 de AudioPhoto) en travel_health_activity.
// Solo se usa si existe `totales`; cualquier otro formato se queda en la copia íntegra.
function guardarSaludEnTravel({ carpeta, itinerarioId, actividadId }) {
  const salud = leerJsonSeguro(path.join(carpeta, 'salud.json'));
  const t = salud && salud.totales;
  if (!t || !itinerarioId) return Promise.resolve(false);

  const manifest = leerJsonSeguro(path.join(carpeta, 'manifest.json')) || {};
  const fecha = manifest.fecha_inicio || manifest.fecha || new Date().toISOString().slice(0, 19).replace('T', ' ');
  const duracion = (manifest.estadisticas && manifest.estadisticas.duracion_formateada) || '00:00:00';

  const sqlite3 = require('sqlite3').verbose();
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH, (err) => {
      if (err) return reject(err);
    });
    db.run(
      `INSERT INTO travel_health_activity (
         itinerary_id, activity_id, date_walk, user_name, distance_km, duration_total,
         calories_active, calories_total, steps, hr_avg, hr_max
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        itinerarioId,
        actividadId,
        fecha,
        'AudioPhoto',
        t.distanciaKm || 0,
        duracion,
        t.caloriasActivas || 0,
        t.caloriasActivas || 0,
        t.pasos || 0,
        t.fcMedia || null,
        t.fcMax || null
      ],
      function (err) {
        db.close();
        if (err) return reject(err);
        resolve(true);
      }
    );
  });
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function leerRegistro() {
  try {
    return JSON.parse(fs.readFileSync(REGISTRO_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function guardarRegistro(registro) {
  fs.mkdirSync(path.dirname(REGISTRO_PATH), { recursive: true });
  fs.writeFileSync(REGISTRO_PATH, JSON.stringify(registro, null, 2), 'utf8');
}

// Cada envío usa una carpeta temporal propia; se borra al terminar.
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(STAGING_DIR, crypto.randomUUID());
      fs.mkdirSync(dir, { recursive: true });
      req.stagingDir = dir;
      cb(null, dir);
    },
    filename: (req, file, cb) => cb(null, path.basename(file.originalname))
  }),
  limits: {
    fileSize: 5 * 1024 * 1024 * 1024, // mismo límite que /import-tracking
    files: 500
  }
});

// ----------------------------------------------------------------------------
// GET /ping — AudioPhoto lo usa para comprobar que la dirección es Travel
// ----------------------------------------------------------------------------
// ¿Sigue existiendo el viaje en Travel?
function viajeExiste(viajeId) {
  if (!viajeId) return Promise.resolve(false);
  const sqlite3 = require('sqlite3').verbose();
  const db = new sqlite3.Database(DB_PATH, sqlite3.OPEN_READONLY);
  return new Promise((resolve) => {
    db.get('SELECT id FROM viajes WHERE id = ?', [viajeId], (err, row) => {
      db.close();
      resolve(!err && !!row);
    });
  });
}

// Aplica la fecha de la carpeta de la ruta (YYYYMMDD en rutaId) a viaje, itinerario y salud.
// Devuelve la fecha aplicada (YYYY-MM-DD) o null si el nombre no trae fecha válida.
function corregirFechaViaje({ rutaId, viajeId, itinerarioId, actividadId }) {
  // Solo fechas delimitadas por guiones bajos o inicio/fin, p. ej. Recorrido_20261106_111700
  const m = String(rutaId || '').match(/(?:^|_)(\d{4})(\d{2})(\d{2})(?=_|$)/);
  if (!m) return Promise.resolve(null);
  const [y, mo, d] = [m[1], m[2], m[3]];
  const fecha = new Date(`${y}-${mo}-${d}T12:00:00Z`);
  if (isNaN(fecha) || fecha.toISOString().slice(0, 10) !== `${y}-${mo}-${d}`) return Promise.resolve(null);
  const iso = `${y}-${mo}-${d}`;
  const ddmmyyyy = `${d}/${mo}/${y}`;

  const sqlite3 = require('sqlite3').verbose();
  const db = new sqlite3.Database(DB_PATH);
  const run = (sql, params) => new Promise((resolve, reject) => {
    db.run(sql, params, function (err) { err ? reject(err) : resolve(this.changes); });
  });
  const get = (sql, params) => new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
  });

  return (async () => {
    try {
      const viaje = await get('SELECT nombre FROM viajes WHERE id = ?', [viajeId]);
      if (!viaje) return null;
      // Sustituye la fecha dd/mm/yyyy del nombre por la correcta, si la lleva
      const nombre = String(viaje.nombre || '').replace(/\d{2}\/\d{2}\/\d{4}/, ddmmyyyy);
      await run('UPDATE viajes SET fecha_inicio = ?, fecha_fin = ?, nombre = ? WHERE id = ?', [iso, iso, nombre, viajeId]);
      if (itinerarioId) {
        await run('UPDATE ItinerarioGeneral SET fechaInicio = ?, fechaFin = ? WHERE id = ?', [iso, iso, itinerarioId]);
      }
      if (actividadId) {
        // La salud guarda fecha y hora: se conserva la hora y se cambia el día
        await run("UPDATE travel_health_activity SET date_walk = ? || substr(date_walk, 11) WHERE activity_id = ?", [iso, actividadId]);
      }
      return iso;
    } finally {
      db.close();
    }
  })();
}

// Travel genera las miniaturas de vídeo en un lote único: si ya hay uno en marcha, el nuevo
// se salta sin procesar nada. Aquí se reintenta en segundo plano hasta que no quedan pendientes.
function generarMiniaturasEnSegundoPlano(intentosMax = 6) {
  const esperar = (ms) => new Promise(r => setTimeout(r, ms));
  (async () => {
    for (let intento = 1; intento <= intentosMax; intento++) {
      try {
        const r = await fetch('http://127.0.0.1:3000/api/admin/generate-missing-thumbnails', { method: 'POST' });
        const j = await r.json();
        const m = /Procesados (\d+) vídeos de un total de (\d+)/.exec(j.mensaje || '');
        if (!m || Number(m[2]) === 0) return; // no quedan vídeos sin miniatura
        if (Number(m[1]) === Number(m[2])) return; // todo procesado
      } catch (e) {
        console.warn('⚠️ [TravelBridge] Miniaturas (intento ' + intento + '):', e.message);
      }
      await esperar(15000);
    }
  })();
}

router.get('/ping', (req, res) => {
  res.json({ success: true, app: 'travel-memory', servicio: 'travel-bridge', version: VERSION });
});

// ----------------------------------------------------------------------------
// POST /import — campos: rutaId, destino, tipoActividadId, modo (opcional)
//                archivos: manifest.json, recorrido.gpx, fotos/, audios/, ...
// ----------------------------------------------------------------------------
router.post('/import', upload.any(), async (req, res) => {
  const { rutaId, destino, tipoActividadId, modo } = req.body || {};
  const carpeta = req.stagingDir;

  try {
    if (!rutaId || !destino || !tipoActividadId) {
      throw httpError(400, 'Faltan campos obligatorios: rutaId, destino, tipoActividadId');
    }
    if (!req.files || req.files.length === 0) {
      throw httpError(400, 'No se recibieron archivos');
    }

    const registro = leerRegistro();
    // Si el viaje se borró en Travel, la entrada ya no es válida: se libera para reenviar
    if (registro[rutaId] && !(await viajeExiste(registro[rutaId].viajeId))) {
      delete registro[rutaId];
      guardarRegistro(registro);
    }
    if (registro[rutaId]) {
      return res.status(409).json({
        success: false,
        error: 'Esta ruta ya está en Travel',
        ...registro[rutaId]
      });
    }

    // Reenvío a /import-tracking: misma lógica que la importación manual.
    const form = new FormData();
    form.append('destino', String(destino));
    form.append('tipoActividadId', String(tipoActividadId));
    // /import-tracking busca por nombre base y se queda con el PRIMER manifest.json que encuentra.
    // Por eso se reenvía solo lo que él necesita: el manifest de la raíz (primero), los ficheros
    // de la raíz y las carpetas de multimedia. Las subcarpetas origen/ y gpx/ se quedan en la copia íntegra.
    const ruta = (f) => nombreDecodificado(f.originalname).replace(/\\/g, '/').replace(/^\/+/, '');
    const esParaImportar = (f) => {
      const r = ruta(f);
      return !r.includes('/') || /^(fotos|audios|videos)\//.test(r);
    };
    const ordenados = req.files
      .filter(esParaImportar)
      .sort((a, b) => (ruta(a) === 'manifest.json' ? -1 : ruta(b) === 'manifest.json' ? 1 : 0));
    for (const f of ordenados) {
      form.append('files', new Blob([fs.readFileSync(f.path)]), path.basename(ruta(f)));
    }

    const respuesta = await fetch(IMPORT_URL, { method: 'POST', body: form });
    const json = await respuesta.json().catch(() => ({}));

    if (!respuesta.ok || !json.success) {
      throw httpError(502, json.error || json.mensaje || `Travel respondió ${respuesta.status}`);
    }

    registro[rutaId] = {
      viajeId: json.viajeId,
      itinerarioId: json.itinerarioId,
      actividadId: json.actividadId,
      modo: modo || null,
      enviadoAt: new Date().toISOString()
    };
    guardarRegistro(registro);

    // Copia íntegra del paquete y resumen de salud. Si fallan, la importación sigue siendo válida.
    const avisos = [];
    let carpetaCopia = null;
    try {
      carpetaCopia = guardarCopiaCompleta(req.files, json.actividadId);
    } catch (e) {
      avisos.push(`No se pudo guardar la copia íntegra: ${e.message}`);
    }
    if (carpetaCopia) {
      try {
        // itinerary_id de la tabla de salud apunta a viajes.id (no a itinerarios)
        const saludGuardada = await guardarSaludEnTravel({
          carpeta: carpetaCopia,
          itinerarioId: json.viajeId,
          actividadId: json.actividadId
        });
        if (saludGuardada) registro[rutaId].salud = true;
      } catch (e) {
        avisos.push(`No se pudo guardar la salud: ${e.message}`);
      }
    }

    // Fecha de la ruta: la que dice el nombre de la carpeta (YYYYMMDD), no la del importador
    try {
      const corregida = await corregirFechaViaje({
        rutaId,
        viajeId: json.viajeId,
        itinerarioId: json.itinerarioId,
        actividadId: json.actividadId
      });
      if (corregida) registro[rutaId].fecha = corregida;
    } catch (e) {
      avisos.push(`No se pudo corregir la fecha: ${e.message}`);
    }
    guardarRegistro(registro);

    // Miniaturas de vídeo en segundo plano (no bloquea la respuesta)
    generarMiniaturasEnSegundoPlano();

    return res.status(201).json({
      success: true,
      rutaId,
      ...registro[rutaId],
      resumen: json.resumen,
      avisos
    });
  } catch (err) {
    console.error('❌ [TravelBridge] Error en importación:', err.message);
    return res.status(err.status || 500).json({ success: false, error: err.message });
  } finally {
    if (carpeta) {
      fs.rmSync(carpeta, { recursive: true, force: true });
    }
  }
});

// ----------------------------------------------------------------------------
// GET /actividades/:id/extras — datos de AudioPhoto guardados para esa actividad.
// Si la actividad no viene del puente, responde { disponible: false } y no muestra nada.
// ----------------------------------------------------------------------------
router.get('/actividades/:id/extras', (req, res) => {
  const id = String(req.params.id || '').replace(/[^0-9]/g, '');
  const carpeta = path.join(EXTRAS_DIR, id);
  if (!id || !fs.existsSync(carpeta)) {
    return res.json({ disponible: false });
  }

  const manifest = leerJsonSeguro(path.join(carpeta, 'manifest.json')) || {};
  const cronica = leerJsonSeguro(path.join(carpeta, 'cronica_ai.json'));
  const unificacion = leerJsonSeguro(path.join(carpeta, 'unificacion.json'));
  const salud = leerJsonSeguro(path.join(carpeta, 'salud.json'));

  const contar = (sub) => {
    try {
      return fs.readdirSync(path.join(carpeta, sub)).length;
    } catch {
      return 0;
    }
  };

  return res.json({
    disponible: true,
    nombre: manifest.nombre || null,
    cronica: cronica || null,
    comercios: Array.isArray(manifest.comercios) ? manifest.comercios : [],
    unificacion: unificacion ? { fuentes: unificacion.fuentes || unificacion.origen || null, resumen: unificacion } : null,
    salud: salud ? { version: salud.version || null, totales: salud.totales || null } : null,
    ficheros: { fotos: contar('fotos'), audios: contar('audios'), videos: contar('videos') }
  });
});

module.exports = router;
