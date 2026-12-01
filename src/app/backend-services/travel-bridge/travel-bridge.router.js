/**
 * ==============================================================================
 * PUENTE AUDIOPHOTO → TRAVEL (/api/travel-bridge)
 * ------------------------------------------------------------------------------
 * No modifica /import-tracking ni los cálculos comunes de Travel: prepara una copia
 * adaptada de los datos, se la pasa al importador, ajusta SOLO el viaje creado y
 * guarda una copia íntegra de los originales.
 *
 *   GET  /ping                      → comprueba que el servidor es Travel
 *   POST /import                    → recibe el paquete de AudioPhoto
 *   POST /reparar/:actividadId      → vuelve a aplicar los datos (solo importadas por el puente)
 *   GET  /actividades/:id/extras    → datos de AudioPhoto para la web
 * ==============================================================================
 */

const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sqlite3 = require('sqlite3');
const { adaptar, limpiarGpx, fechasDelTrack, unirSalud, ritmoAHms, aSegundos, aHms, num } = require('./adaptador');
const exportador = require('./exportador');

const router = express.Router();

const VERSION = 2;
// src/app/backend-services/travel-bridge → raíz del proyecto
const RAIZ = path.resolve(__dirname, '..', '..', '..', '..');
const UPLOADS_DIR = path.join(RAIZ, 'uploads');
const STAGING_DIR = path.join(UPLOADS_DIR, 'travel-bridge-staging');
const REGISTRO_PATH = path.join(UPLOADS_DIR, 'travel-bridge', 'registro.json');
const SERVIDOR = `http://127.0.0.1:${process.env.PORT || 3000}`;
const IMPORT_URL = process.env.TRAVEL_BRIDGE_IMPORT_URL || `${SERVIDOR}/import-tracking`;
// Copia íntegra de cada paquete de AudioPhoto (todos sus ficheros), por actividad
const EXTRAS_DIR = path.join(UPLOADS_DIR, 'travel-bridge', 'actividades');
const DB_PATH = path.join(RAIZ, 'viajes.db');

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------
function leerJsonSeguro(ruta) {
  try {
    return JSON.parse(fs.readFileSync(ruta, 'utf8'));
  } catch {
    return null;
  }
}

function leerTexto(ruta) {
  try {
    return fs.readFileSync(ruta, 'utf8');
  } catch {
    return null;
  }
}

// Ruta relativa segura (sin ".." ni rutas absolutas)
function rutaRelativaSegura(nombre) {
  return String(nombre || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(p => p && p !== '.' && p !== '..')
    .join('/');
}

// El cliente envía cada nombre como encodeURIComponent(rutaRelativa), porque multer
// elimina las carpetas de los nombres de fichero. Aquí se recupera la ruta real.
function rutaDe(f) {
  let nombre = String(f.originalname || '');
  try { nombre = decodeURIComponent(nombre); } catch { /* se usa tal cual */ }
  return rutaRelativaSegura(nombre);
}

function listarRecursivo(dir, base = dir, salida = []) {
  let entradas = [];
  try { entradas = fs.readdirSync(dir, { withFileTypes: true }); } catch { return salida; }
  for (const e of entradas) {
    const ruta = path.join(dir, e.name);
    if (e.isDirectory()) listarRecursivo(ruta, base, salida);
    else salida.push({ rel: path.relative(base, ruta).replace(/\\/g, '/'), bytes: fs.statSync(ruta).size });
  }
  return salida;
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const leerRegistro = () => leerJsonSeguro(REGISTRO_PATH) || {};

function guardarRegistro(registro) {
  fs.mkdirSync(path.dirname(REGISTRO_PATH), { recursive: true });
  fs.writeFileSync(REGISTRO_PATH, JSON.stringify(registro, null, 2), 'utf8');
}

function abrirDb() {
  const db = new sqlite3.Database(DB_PATH);
  db.configure('busyTimeout', 10000);
  const run = (sql, p = []) => new Promise((resolve, reject) => {
    db.run(sql, p, function (err) { err ? reject(err) : resolve(this); });
  });
  const get = (sql, p = []) => new Promise((resolve, reject) => {
    db.get(sql, p, (err, row) => (err ? reject(err) : resolve(row)));
  });
  const all = (sql, p = []) => new Promise((resolve, reject) => {
    db.all(sql, p, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
  return { run, get, all, close: () => new Promise(r => db.close(() => r())) };
}

async function viajeExiste(viajeId) {
  if (!viajeId) return false;
  const db = abrirDb();
  try {
    return !!(await db.get('SELECT id FROM viajes WHERE id = ?', [viajeId]));
  } finally {
    await db.close();
  }
}

// Salud propia de la ruta o, si no la hay, la de las rutas del reloj enviadas con ella
function leerSalud(carpeta) {
  const propia = leerJsonSeguro(path.join(carpeta, 'salud.json'));
  if (propia && propia.totales) return propia;
  const delReloj = listarRecursivo(carpeta)
    .filter(f => /^salud_reloj(_\d+)?\.json$/.test(f.rel))
    .map(f => leerJsonSeguro(path.join(carpeta, f.rel)));
  return unirSalud(delReloj);
}

// ---------------------------------------------------------------------------
// Salud: todos los campos que Travel tiene columnas para guardar
// ---------------------------------------------------------------------------
async function guardarSalud(db, { salud, cifrasRuta, viajeId, actividadId, fecha }) {
  const t = salud && salud.totales;
  if (!t) return false;

  await db.run('DELETE FROM travel_health_splits WHERE health_activity_id IN (SELECT id FROM travel_health_activity WHERE activity_id = ?)', [actividadId]);
  await db.run('DELETE FROM travel_health_activity WHERE activity_id = ?', [actividadId]);

  const zonas = (salud.heart_rate && salud.heart_rate.zones) || {};
  const dateWalk = fecha ? `${fecha.inicio} ${fecha.horaInicio || '00:00'}:00` : new Date().toISOString().slice(0, 19).replace('T', ' ');
  const intervalos = Array.isArray(salud.intervalos) ? salud.intervalos : [];

  const insert = await db.run(
    `INSERT INTO travel_health_activity (
       itinerary_id, activity_id, date_walk, user_name, distance_km, duration_total,
       calories_active, calories_total, steps, pace_avg, cadence_avg, stride_avg_cm, hr_avg, hr_max,
       zone_light, zone_intensive, zone_aerobic, zone_anaerobic, zone_vo2max, tramos_data
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      viajeId, // itinerary_id de esta tabla apunta a viajes.id
      actividadId, dateWalk, 'AudioPhoto',
      cifrasRuta.km, cifrasRuta.duracion,
      Math.round(num(t.caloriasActivas)),
      Math.round(num(salud.caloriasTotales || salud.calories_total || t.caloriasActivas)),
      cifrasRuta.pasos,
      ritmoAHms(salud.ritmoMedio || salud.pace_avg),
      num(t.cadenciaMedia) || null,
      num(t.zancadaMedia) || null,
      num(t.fcMedia) || null,
      num(t.fcMax) || null,
      zonas.calentamiento || null, zonas.quema_grasas || null, zonas.aerobico || null,
      zonas.anaerobico || null, zonas.limite_vo2 || null,
      intervalos.length ? JSON.stringify(intervalos) : null
    ]
  );

  for (let i = 0; i < intervalos.length; i++) {
    for (const s of intervalos[i].splits || []) {
      const ritmo = ritmoAHms(s.pace) || (aSegundos(s.pace) ? aHms(aSegundos(s.pace)) : null);
      if (!ritmo || !s.km) continue;
      await db.run('INSERT INTO travel_health_splits (health_activity_id, km_number, pace, tramo) VALUES (?, ?, ?, ?)',
        [insert.lastID, s.km, ritmo, i + 1]);
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Aplica los datos de AudioPhoto SOLO a la actividad creada por el puente
// ---------------------------------------------------------------------------
async function aplicarDatos({ rutaId, viajeId, itinerarioId, actividadId }) {
  const carpeta = path.join(EXTRAS_DIR, String(actividadId));
  const manifest = leerJsonSeguro(path.join(carpeta, 'manifest.json'));
  if (!manifest) throw new Error('No hay copia de manifest.json para esta actividad');
  const est = leerJsonSeguro(path.join(carpeta, 'estadisticas.json')) || {};
  const salud = leerSalud(carpeta);
  const gpx = leerTexto(path.join(carpeta, 'recorrido.gpx')) || leerTexto(path.join(carpeta, 'gpx', 'recorrido.gpx'));

  const datos = adaptar(manifest, est, salud);
  const c = datos.cifras;
  const fecha = fechasDelTrack(gpx, rutaId);
  const avisos = [];
  if (fecha && fecha.diasConDatos > 1) {
    avisos.push(`El recorrido contiene puntos de ${fecha.diasConDatos} días distintos (${fecha.inicio} a ${fecha.fin}).`);
  }

  // Ficheros adaptados que leen las pantallas de Travel (los originales siguen en la copia)
  const destino = path.join(UPLOADS_DIR, String(viajeId), String(actividadId));
  fs.mkdirSync(path.join(destino, 'metadata'), { recursive: true });
  fs.writeFileSync(path.join(destino, 'metadata', 'manifest.json'), JSON.stringify(datos.manifest, null, 2));
  fs.writeFileSync(path.join(destino, 'metadata', 'estadisticas.json'), JSON.stringify(datos.estadisticas, null, 2));
  if (gpx) {
    fs.mkdirSync(path.join(destino, 'gpx'), { recursive: true });
    fs.writeFileSync(path.join(destino, 'gpx', 'recorrido.gpx'), limpiarGpx(gpx));
  }

  const lineas = [
    `Distancia: ${c.km} km`,
    `  Duración: ${c.duracion}`,
    `  Velocidad media: ${c.velMedia} km/h`,
    `  Calorías: ${c.calorias} kcal`,
    `  Pasos: ${c.pasos}`
  ];
  if (datos.desglose.length) {
    lineas.push('🚲 Desglose transporte:');
    datos.desglose.forEach(d => lineas.push(`  - ${d.nombre}: ${d.distanciaKm} km (${d.duracionFormateada})`));
  }

  let saludGuardada = false;
  const db = abrirDb();
  try {
    await db.run(
      `UPDATE actividades SET descripcion = ?, distanciaKm = ?, distanciaMetros = ?, duracionSegundos = ?,
         duracionFormateada = ?, velocidadMediaKmh = ?, velocidadMaximaKmh = ?, velocidadMinimaKmh = ?,
         calorias = ?, pasosEstimados = ?, puntosGPS = ?, perfilTransporte = ?,
         distanciaGpsOriginal = ?, pasosGpsOriginal = ? WHERE id = ?`,
      [lineas.join('\n'), c.km, c.metros, c.segundos, c.duracion, c.velMedia, c.velMax, c.velMin,
        c.calorias, c.pasos, fecha ? fecha.puntos : 0, datos.perfil, c.km, c.pasos, actividadId]
    );

    const viaje = await db.get('SELECT nombre, destino FROM viajes WHERE id = ?', [viajeId]);
    if (viaje && fecha) {
      const [y, m, d] = fecha.inicio.split('-');
      const nombre = `${viaje.destino} - ${d}/${m}/${y} - ${c.km} km`;
      await db.run('UPDATE viajes SET nombre = ?, descripcion = ?, fecha_inicio = ?, fecha_fin = ? WHERE id = ?',
        [nombre, `Tracking importado desde AudioPhotoApp - ${c.km} km - ${c.duracion}`, fecha.inicio, fecha.fin, viajeId]);
      await db.run('UPDATE ItinerarioGeneral SET fechaInicio = ?, fechaFin = ?, duracionDias = ?, descripcionGeneral = ? WHERE id = ?',
        [fecha.inicio, fecha.fin, fecha.dias, `Recorrido de ${c.km} km en ${c.duracion}`, itinerarioId]);
      await db.run('UPDATE actividades SET horaInicio = ?, horaFin = ? WHERE id = ?',
        [fecha.horaInicio, fecha.horaFin, actividadId]);
    }

    // Dirección, origen y nota de cada foto/vídeo/audio, dentro de sus metadatos
    for (const item of datos.manifest.multimedia) {
      const nombre = path.basename(String(item.archivo || item.nombre || ''));
      const extra = {};
      for (const k of ['direccion', 'poblacion', 'provincia', 'pais', 'origen', 'duracionSegundos']) {
        if (item[k]) extra[k] = item[k];
      }
      if (!nombre || !Object.keys(extra).length) continue;
      const filas = await db.all('SELECT id, metadatos FROM archivos WHERE actividadId = ? AND nombreArchivo = ?', [actividadId, nombre]);
      for (const fila of filas) {
        let previo = {};
        try { previo = JSON.parse(fila.metadatos || '{}'); } catch { /* metadatos ilegibles */ }
        await db.run('UPDATE archivos SET metadatos = ? WHERE id = ?', [JSON.stringify({ ...previo, ...extra }), fila.id]);
      }
    }

    saludGuardada = await guardarSalud(db, { salud, cifrasRuta: c, viajeId, actividadId, fecha });
  } finally {
    await db.close();
  }

  // Totales del viaje recién creado, con la función que ya usa Travel
  if (typeof global.actualizarEstadisticasTotalesViaje === 'function') {
    await global.actualizarEstadisticasTotalesViaje(viajeId);
  }

  return { salud: saludGuardada, fecha: fecha ? fecha.inicio : null, avisos };
}

// Comprueba que cada foto, vídeo y audio de la ruta está en Travel y con el mismo tamaño
async function verificarImportacion(actividadId) {
  const carpeta = path.join(EXTRAS_DIR, String(actividadId));
  const manifest = leerJsonSeguro(path.join(carpeta, 'manifest.json')) || {};
  const copia = listarRecursivo(carpeta);
  const db = abrirDb();
  let filas = [];
  try {
    filas = await db.all('SELECT nombreArchivo, rutaArchivo FROM archivos WHERE actividadId = ?', [actividadId]);
  } finally {
    await db.close();
  }

  const faltan = [];
  for (const item of manifest.multimedia || []) {
    const rel = rutaRelativaSegura(item.archivo || item.nombre);
    const nombre = path.basename(rel);
    const original = copia.find(f => f.rel === rel) || copia.find(f => /^(fotos|videos|audios)\/[^/]+$/.test(f.rel) && path.basename(f.rel) === nombre);
    const fila = filas.find(f => f.nombreArchivo === nombre);
    const enTravel = fila && path.join(UPLOADS_DIR, fila.rutaArchivo);
    if (!original) faltan.push(`${nombre} (no venía en el envío)`);
    else if (!enTravel || !fs.existsSync(enTravel)) faltan.push(`${nombre} (no importado)`);
    else if (fs.statSync(enTravel).size !== original.bytes) faltan.push(`${nombre} (tamaño distinto)`);
  }
  return faltan;
}

// Travel genera las miniaturas de vídeo en un lote único: si ya hay uno en marcha, el nuevo
// se salta sin procesar nada. Aquí se reintenta en segundo plano hasta que no quedan pendientes.
function generarMiniaturasEnSegundoPlano(intentosMax = 6) {
  const esperar = (ms) => new Promise(r => setTimeout(r, ms));
  (async () => {
    for (let intento = 1; intento <= intentosMax; intento++) {
      try {
        const r = await fetch(`${SERVIDOR}/api/admin/generate-missing-thumbnails`, { method: 'POST' });
        const j = await r.json();
        const m = /Procesados (\d+) vídeos de un total de (\d+)/.exec(j.mensaje || '');
        if (!m || Number(m[2]) === 0) return;
        if (Number(m[1]) === Number(m[2])) return;
      } catch (e) {
        console.warn('⚠️ [TravelBridge] Miniaturas (intento ' + intento + '):', e.message);
      }
      await esperar(15000);
    }
  })();
}

// Una carpeta temporal por petición y un nombre único por fichero; se borra al terminar.
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      if (!req.stagingDir) {
        req.stagingDir = path.join(STAGING_DIR, crypto.randomUUID());
        fs.mkdirSync(req.stagingDir, { recursive: true });
      }
      cb(null, req.stagingDir);
    },
    filename: (req, file, cb) => {
      req.contadorFicheros = (req.contadorFicheros || 0) + 1;
      cb(null, `f${req.contadorFicheros}`);
    }
  }),
  limits: {
    fileSize: 5 * 1024 * 1024 * 1024,
    fieldSize: 10 * 1024 * 1024,
    files: 3000
  }
});

const limpiar = (dir) => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); };

// Los errores de subida (límites, conexión cortada) responden en JSON y no dejan temporales
function recibirFicheros(req, res, next) {
  req.on('aborted', () => setTimeout(() => limpiar(req.stagingDir), 1000));
  upload.any()(req, res, (err) => {
    if (!err) return next();
    limpiar(req.stagingDir);
    res.status(400).json({ success: false, error: `No se pudo recibir la ruta: ${err.message}` });
  });
}

router.get('/ping', (req, res) => {
  res.json({ success: true, app: 'travel-memory', servicio: 'travel-bridge', version: VERSION });
});

// ----------------------------------------------------------------------------
// POST /import — campos: rutaId, destino, tipoActividadId, modo, inventario
// ----------------------------------------------------------------------------
router.post('/import', recibirFicheros, async (req, res) => {
  const { rutaId, destino, tipoActividadId, modo, inventario } = req.body || {};
  const carpeta = req.stagingDir;

  try {
    if (!rutaId || !destino || !tipoActividadId) {
      throw httpError(400, 'Faltan campos obligatorios: rutaId, destino, tipoActividadId');
    }
    if (!req.files || req.files.length === 0) {
      throw httpError(400, 'No se recibieron archivos');
    }

    const porRuta = new Map(req.files.map(f => [rutaDe(f), f]));

    // La app declara lo que envía: si algo no llega completo, no se importa nada
    let declarado = [];
    try { declarado = JSON.parse(inventario || '[]'); } catch { throw httpError(400, 'Inventario ilegible'); }
    const incompletos = declarado.filter(d => {
      const f = porRuta.get(rutaRelativaSegura(d.ruta));
      return !f || f.size !== d.bytes;
    });
    if (incompletos.length) {
      throw httpError(400, `Llegaron incompletos ${incompletos.length} ficheros (p. ej. ${incompletos[0].ruta})`);
    }

    const registro = leerRegistro();
    // Si el viaje se borró en Travel, la entrada ya no es válida: se libera para reenviar
    if (registro[rutaId] && !(await viajeExiste(registro[rutaId].viajeId))) {
      delete registro[rutaId];
      guardarRegistro(registro);
    }
    // Un paquete que ya viene de Travel (travel_origen.json) no se vuelve a importar
    const origen = porRuta.get('travel_origen.json');
    const datosOrigen = origen && leerJsonSeguro(origen.path);
    if (datosOrigen && datosOrigen.actividadId) {
      const db = abrirDb();
      let existe = null;
      try { existe = await db.get('SELECT id FROM actividades WHERE id = ?', [datosOrigen.actividadId]); } finally { await db.close(); }
      if (existe) {
        return res.status(409).json({ success: false, error: 'Esta ruta ya está en Travel', actividadId: datosOrigen.actividadId });
      }
    }
    if (registro[rutaId]) {
      return res.status(409).json({ success: false, error: 'Esta ruta ya está en Travel', ...registro[rutaId] });
    }

    const manifestFile = porRuta.get('manifest.json');
    const manifest = manifestFile && leerJsonSeguro(manifestFile.path);
    if (!manifest) throw httpError(400, 'La ruta no tiene un manifest.json válido');
    const estFile = porRuta.get('estadisticas.json');
    const est = (estFile && leerJsonSeguro(estFile.path)) || {};
    const saludFile = porRuta.get('salud.json');
    const salud = saludFile ? leerJsonSeguro(saludFile.path) : unirSalud(
      [...porRuta].filter(([r]) => /^salud_reloj(_\d+)?\.json$/.test(r)).map(([, f]) => leerJsonSeguro(f.path)));
    const datos = adaptar(manifest, est, salud);

    // Reenvío a /import-tracking: misma lógica que la importación manual, con datos adaptados.
    // Solo ficheros de la raíz y multimedia de primer nivel (las copias originales tienen
    // los mismos nombres y el importador podría coger la equivocada).
    const form = new FormData();
    form.append('destino', String(destino));
    form.append('tipoActividadId', String(tipoActividadId));
    const texto = (contenido) => new Blob([contenido]);
    form.append('files', texto(JSON.stringify(datos.manifest)), 'manifest.json');
    form.append('files', texto(JSON.stringify(datos.estadisticas)), 'estadisticas.json');

    for (const [rel, f] of porRuta) {
      if (rel === 'manifest.json' || rel === 'estadisticas.json') continue;
      const enRaiz = !rel.includes('/');
      if (!enRaiz && !/^(fotos|audios|videos)\/[^/]+$/.test(rel)) continue;
      // El vídeo viral generado no es un recuerdo de la ruta: queda en la copia
      if (enRaiz && /\.(mp4|mov|webm)$/i.test(rel)) continue;
      if (/\.gpx$/i.test(rel)) {
        form.append('files', texto(limpiarGpx(fs.readFileSync(f.path, 'utf8'))), path.basename(rel));
      } else {
        form.append('files', await fs.openAsBlob(f.path), path.basename(rel));
      }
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

    const avisos = [];
    // Copia íntegra de todos los originales
    try {
      const destinoCopia = path.join(EXTRAS_DIR, String(json.actividadId));
      fs.rmSync(destinoCopia, { recursive: true, force: true });
      for (const [rel, f] of porRuta) {
        if (!rel) continue;
        const ruta = path.join(destinoCopia, rel);
        fs.mkdirSync(path.dirname(ruta), { recursive: true });
        fs.copyFileSync(f.path, ruta);
      }
    } catch (e) {
      avisos.push(`No se pudo guardar la copia íntegra: ${e.message}`);
    }

    try {
      const r = await aplicarDatos({ rutaId, ...registro[rutaId] });
      avisos.push(...r.avisos);
      if (r.salud) registro[rutaId].salud = true;
      if (r.fecha) registro[rutaId].fecha = r.fecha;
    } catch (e) {
      avisos.push(`No se pudieron aplicar todos los datos: ${e.message}`);
    }
    guardarRegistro(registro);

    try {
      const faltan = await verificarImportacion(json.actividadId);
      if (faltan.length) avisos.push(`Faltan ${faltan.length} recuerdos en Travel: ${faltan.slice(0, 5).join(', ')}`);
    } catch (e) {
      avisos.push(`No se pudo verificar la importación: ${e.message}`);
    }

    generarMiniaturasEnSegundoPlano();

    return res.status(201).json({ success: true, rutaId, ...registro[rutaId], resumen: json.resumen, avisos });
  } catch (err) {
    console.error('❌ [TravelBridge] Error en importación:', err.message);
    return res.status(err.status || 500).json({ success: false, error: err.message });
  } finally {
    limpiar(carpeta);
  }
});

// Vuelve a aplicar los datos de la copia a una ruta que ya importó el puente
router.post('/reparar/:actividadId', async (req, res) => {
  const actividadId = Number(req.params.actividadId);
  const registro = leerRegistro();
  const entrada = Object.entries(registro).find(([, v]) => v.actividadId === actividadId);
  if (!entrada) return res.status(404).json({ success: false, error: 'Esa actividad no la importó el puente' });
  const [rutaId, datos] = entrada;
  try {
    if (!(await viajeExiste(datos.viajeId))) throw httpError(404, 'El viaje ya no existe');
    const r = await aplicarDatos({ rutaId, ...datos });
    if (r.salud) datos.salud = true;
    if (r.fecha) datos.fecha = r.fecha;
    guardarRegistro(registro);
    res.json({ success: true, rutaId, ...r, faltan: await verificarImportacion(actividadId) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// ----------------------------------------------------------------------------
// GET /actividades/:id/extras — todo lo de AudioPhoto guardado para esa actividad.
// Si la actividad no viene del puente, responde { disponible: false } y no muestra nada.
// ----------------------------------------------------------------------------
router.get('/actividades/:id/extras', (req, res) => {
  const id = String(req.params.id || '').replace(/[^0-9]/g, '');
  const carpeta = path.join(EXTRAS_DIR, id);
  if (!id || !fs.existsSync(carpeta)) {
    return res.json({ disponible: false });
  }

  const manifest = leerJsonSeguro(path.join(carpeta, 'manifest.json')) || {};
  const est = leerJsonSeguro(path.join(carpeta, 'estadisticas.json')) || {};
  const unificacion = leerJsonSeguro(path.join(carpeta, 'unificacion.json'));
  const salud = leerSalud(carpeta);
  const multimedia = Array.isArray(manifest.multimedia) ? manifest.multimedia : [];
  const url = (rel) => `/uploads/travel-bridge/actividades/${id}/${rel.split('/').map(encodeURIComponent).join('/')}`;
  const contar = (tipo) => multimedia.filter(m => String(m.tipo).toLowerCase() === tipo).length;
  const enMultimedia = new Set(multimedia.map(m => rutaRelativaSegura(m.archivo)));

  return res.json({
    disponible: true,
    nombre: manifest.nombre || null,
    cronica: leerJsonSeguro(path.join(carpeta, 'cronica_ai.json')),
    comercios: Array.isArray(manifest.comercios) ? manifest.comercios : [],
    unificacion: unificacion ? {
      carpetas: unificacion.carpetasOrigen || manifest.rutasOrigen || [],
      avisos: unificacion.avisos || []
    } : null,
    estadisticas: {
      enMarcha: est.tiempoMarchaFormateado || null,
      parado: est.tiempoParadaFormateado || null,
      pausado: est.tiempoPausaFormateado || null,
      total: est.tiempoFormateado || null,
      altitudMax: est.maxAltitude ?? null,
      altitudMin: est.minAltitude ?? null,
      cadencia: est.cadenciaMedia ?? null,
      zancada: est.zancadaMedia ?? null,
      pausas: est.pausasDetectadas || manifest.pausasDetectadas || [],
      sesiones: est.sesiones || manifest.sesiones || []
    },
    salud: salud || null,
    recuerdos: multimedia.map(m => ({
      tipo: m.tipo,
      nombre: path.basename(String(m.archivo || m.nombre || '')),
      direccion: [m.direccion, m.poblacion].filter(Boolean).join(', ') || null,
      origen: m.origen || null,
      url: m.archivo ? url(rutaRelativaSegura(m.archivo)) : null
    })),
    otrosFicheros: listarRecursivo(carpeta)
      .filter(f => !enMultimedia.has(f.rel))
      .map(f => ({ ruta: f.rel, bytes: f.bytes, url: url(f.rel) })),
    ficheros: { fotos: contar('foto'), audios: contar('audio'), videos: contar('video') }
  });
});

// ----------------------------------------------------------------------------
// EXPORTAR A AUDIOPHOTO (solo lectura): inventario y descarga fichero a fichero
// ----------------------------------------------------------------------------
const soloNumero = (req, res, next) => {
  if (!/^\d+$/.test(String(req.params.id || ''))) return res.status(400).json({ success: false, error: 'Identificador no válido' });
  next();
};

router.get('/actividades/:id/exportable', soloNumero, async (req, res) => {
  const db = abrirDb();
  try {
    const paq = await exportador.paquete(req.params.id, db);
    res.json(exportador.resumen(paq));
  } catch (err) {
    res.status(err.status || 500).json({ exportable: false, error: err.message });
  } finally {
    await db.close();
  }
});

router.get('/actividades/:id/paquete', soloNumero, async (req, res) => {
  const db = abrirDb();
  try {
    const paq = await exportador.paquete(req.params.id, db);
    if (!paq.ficheros) return res.status(409).json({ success: false, error: paq.motivo });
    res.json({ ...paq, ficheros: paq.ficheros.map(f => ({ n: f.n, ruta: f.ruta, bytes: f.bytes })) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  } finally {
    await db.close();
  }
});

router.get('/actividades/:id/paquete/:n', soloNumero, async (req, res) => {
  const n = Number(req.params.n);
  if (!Number.isInteger(n) || n < 0) return res.status(400).json({ success: false, error: 'Número de fichero no válido' });
  const db = abrirDb();
  try {
    const paq = await exportador.paquete(req.params.id, db);
    if (!paq.ficheros) return res.status(409).json({ success: false, error: paq.motivo });
    const f = exportador.ficheroDePaquete(paq, n);
    if (!f) return res.status(404).json({ success: false, error: 'Fichero no encontrado en el paquete' });
    res.type('application/octet-stream');
    if (f.buffer) return res.send(f.buffer);
    res.set('Content-Length', String(f.bytes));
    fs.createReadStream(f.abs).on('error', () => res.destroy()).pipe(res);
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  } finally {
    await db.close();
  }
});

module.exports = router;
