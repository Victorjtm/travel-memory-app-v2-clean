/**
 * ==============================================================================
 * EXPORTADOR TRAVEL → AUDIOPHOTO
 * ------------------------------------------------------------------------------
 * Construye, en solo lectura, el paquete de una actividad para que la app AudioPhoto
 * lo descargue fichero a fichero.
 *
 *  nivel A → la actividad vino del puente: se devuelve la copia íntegra tal cual.
 *  nivel B → la actividad es anterior: se reconstruye desde la base de datos y los
 *            ficheros de uploads/. Lo que Travel no guardó no se inventa (se avisa).
 *  nivel C → sin GPX ni manifest: no es exportable.
 *
 * El paquete se calcula una vez y se guarda en memoria unos minutos, para que el
 * inventario (nombres y bytes) y la descarga de cada fichero coincidan siempre.
 * ==============================================================================
 */

const fs = require('fs');
const path = require('path');

const RAIZ = path.resolve(__dirname, '..', '..', '..', '..');
const UPLOADS_DIR = path.join(RAIZ, 'uploads');
const EXTRAS_DIR = path.join(UPLOADS_DIR, 'travel-bridge', 'actividades');
const REGISTRO_PATH = path.join(UPLOADS_DIR, 'travel-bridge', 'registro.json');
const TTL_MS = 5 * 60 * 1000;
const cache = new Map();

const TIPO_CARPETA = { foto: 'fotos', video: 'videos', audio: 'audios' };

function leerJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function parseJsonSeguro(texto) {
  try { return texto ? JSON.parse(texto) : null; } catch { return null; }
}

// Resuelve rutas de la BD: "330/495/fotos/x.jpg" o "uploads/x.jpg" (formatos antiguos)
function resolverSubida(rel) {
  if (!rel) return null;
  const limpio = String(rel).replace(/\\/g, '/').replace(/^\/+/, '');
  const candidatos = [limpio, limpio.replace(/^uploads\//, '')];
  for (const c of candidatos) {
    if (c.split('/').includes('..')) continue;
    const abs = path.join(UPLOADS_DIR, c);
    if (abs.startsWith(UPLOADS_DIR) && fs.existsSync(abs) && fs.statSync(abs).isFile()) return abs;
  }
  return null;
}

function nombreSeguro(texto, respaldo) {
  const limpio = String(texto || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return limpio || respaldo;
}

function aSegundos(hms) {
  const p = String(hms || '').split(':').map(Number);
  if (p.length !== 3 || p.some(n => !Number.isFinite(n))) return 0;
  return p[0] * 3600 + p[1] * 60 + p[2];
}

function rutaDeRegistro(actividadId) {
  const registro = leerJson(REGISTRO_PATH) || {};
  const entrada = Object.entries(registro).find(([, v]) => Number(v.actividadId) === Number(actividadId));
  return entrada ? { rutaId: entrada[0], viajeId: entrada[1].viajeId } : null;
}

/** Nivel A: copia íntegra guardada por el puente. */
function construirNivelA(actividadId, fila) {
  const carpetaCopia = path.join(EXTRAS_DIR, String(actividadId));
  const registro = rutaDeRegistro(actividadId);
  const ficheros = [];
  const avisos = [];

  const recorrer = (dir, base) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) recorrer(abs, base);
      else ficheros.push({ ruta: path.relative(base, abs).replace(/\\/g, '/'), abs, bytes: fs.statSync(abs).size });
    }
  };
  recorrer(carpetaCopia, carpetaCopia);

  const manifest = leerJson(path.join(carpetaCopia, 'manifest.json')) || {};
  const carpeta = registro?.rutaId || nombreSeguro(manifest.nombre, `Travel_${actividadId}`);
  if (fila && fila.segmentos > 0) {
    avisos.push('Los recorridos que editaste en Travel no van en el paquete: se exporta la copia original.');
  }
  return { nivel: 'A', carpeta, manifest, ficheros, avisos, viajeId: fila?.viajePrevistoId ?? registro?.viajeId ?? null };
}

/** Nivel B: reconstrucción desde la base de datos. */
async function construirNivelB(actividadId, fila, db) {
  const avisos = [];
  const manifestOriginal = leerJson(fila.rutaManifestAbs) || {};
  const estOriginal = leerJson(fila.rutaEstadisticasAbs) || {};
  const archivos = await db.all('SELECT * FROM archivos WHERE actividadId = ? ORDER BY fechaCreacion, id', [actividadId]);
  const salud = await db.get('SELECT * FROM travel_health_activity WHERE activity_id = ? ORDER BY id DESC LIMIT 1', [actividadId]);
  const splits = salud ? await db.all('SELECT km_number, pace, tramo FROM travel_health_splits WHERE health_activity_id = ? ORDER BY tramo, km_number', [salud.id]) : [];
  const asociados = await db.all(
    `SELECT s.id FROM archivos_asociados s JOIN archivos f ON f.id = s.archivoPrincipalId
     WHERE f.actividadId = ? AND s.tipo = 'audio'`, [actividadId]);
  if (asociados.length) {
    avisos.push(`${asociados.length} audios asociados no se exportan en esta versión.`);
  }

  const ficheros = [];
  const usados = new Set();
  const multimedia = [];
  let contadores = { foto: 0, video: 0, audio: 0 };

  for (const a of archivos) {
    const tipo = a.tipo === 'imagen' ? 'foto' : a.tipo;
    if (!TIPO_CARPETA[tipo]) { avisos.push(`Tipo no exportado: ${a.nombreArchivo} (${a.tipo}).`); continue; }
    const abs = resolverSubida(a.rutaArchivo);
    if (!abs) { avisos.push(`Falta el fichero en Travel: ${a.nombreArchivo}.`); continue; }

    let nombre = path.basename(a.nombreArchivo || path.basename(abs));
    const dot = nombre.lastIndexOf('.');
    const base = dot > 0 ? nombre.slice(0, dot) : nombre;
    const ext = dot > 0 ? nombre.slice(dot) : '';
    if (usados.has(`${TIPO_CARPETA[tipo]}/${nombre}`)) nombre = `${base}_${a.id}${ext}`;
    usados.add(`${TIPO_CARPETA[tipo]}/${nombre}`);
    const ruta = `${TIPO_CARPETA[tipo]}/${nombre}`;
    ficheros.push({ ruta, abs, bytes: fs.statSync(abs).size });

    const geo = parseJsonSeguro(a.geolocalizacion) || {};
    const meta = parseJsonSeguro(a.metadatos) || {};
    const lat = Number(geo.latitud ?? meta.latitude ?? null) || null;
    const lng = Number(geo.longitud ?? meta.longitude ?? null) || null;
    contadores[tipo] += 1;
    multimedia.push({
      tipo,
      archivo: ruta,
      nombre,
      timestamp: a.fechaCreacion ? new Date(a.fechaCreacion.replace(' ', 'T') + (a.fechaCreacion.endsWith('Z') ? '' : 'Z')).toISOString() : null,
      coordenadas: lat !== null ? { lat, lng } : null,
      lat, lng,
      gps: lat !== null ? { lat, lng, altitude: meta.altitude ?? null } : null,
      descripcion: a.descripcion || null,
      ...Object.fromEntries(['direccion', 'poblacion', 'provincia', 'pais', 'origen', 'duracionSegundos']
        .filter(k => meta[k] !== undefined && meta[k] !== null).map(k => [k, meta[k]]))
    });
  }

  // Recorrido GPX tal cual está en disco (Travel no guarda ediciones fuera de segments)
  const gpx = resolverSubida(fila.rutaGpxCompleto);
  if (!gpx) throw new Error('No se encuentra el GPX de la actividad');
  ficheros.push({ ruta: 'recorrido.gpx', abs: gpx, bytes: fs.statSync(gpx).size });

  const titulo = manifestOriginal.nombre || fila.nombre || `Travel_${actividadId}`;
  const nombreCarpeta = `${nombreSeguro(titulo, 'Travel')}_T${actividadId}`;
  const fecha = (fila.horaFechaFuente || fila.fechaCreacion || '').slice(0, 10) || null;

  const estadisticas = {
    fuente: 'Travel',
    fileName: nombreCarpeta,
    fecha,
    horaInicio: fila.horaInicio || null,
    horaFin: fila.horaFin || null,
    distanciaKm: Number(fila.distanciaKm) || 0,
    distancia_km: Number(fila.distanciaKm) || 0,
    distanciaMetros: Number(fila.distanciaMetros) || 0,
    km: Number(fila.distanciaKm) || 0,
    tiempoFormateado: fila.duracionFormateada || '00:00:00',
    tiempoEmpleado: fila.duracionFormateada || '00:00:00',
    duracionSegundos: Number(fila.duracionSegundos) || aSegundos(fila.duracionFormateada),
    velocidadMedia: Number(fila.velocidadMediaKmh) || 0,
    velocidadMediaKmh: Number(fila.velocidadMediaKmh) || 0,
    velocidadMaxima: Number(fila.velocidadMaximaKmh) || 0,
    velocidadMinima: Number(fila.velocidadMinimaKmh) || 0,
    pasos: Number(fila.pasosEstimados) || 0,
    calorias: Number(fila.calorias) || 0,
    numeroFotos: contadores.foto,
    numeroVideos: contadores.video,
    numeroAudios: contadores.audio,
    numPoints: Number(fila.puntosGPS) || 0,
    desgloseTransporte: [{
      tipo: fila.perfilTransporte || 'walking',
      nombre: fila.perfilTransporte || 'A pie',
      distanciaKm: Number(fila.distanciaKm) || 0,
      distanciaMetros: Number(fila.distanciaMetros) || 0,
      duracionSegundos: Number(fila.duracionSegundos) || aSegundos(fila.duracionFormateada),
      pasos: Number(fila.pasosEstimados) || 0
    }]
  };

  const manifest = {
    ...manifestOriginal,
    version: manifestOriginal.version || 1,
    nombre: titulo,
    fecha,
    horaInicio: fila.horaInicio || null,
    horaFin: fila.horaFin || null,
    source: 'Travel',
    estadisticas,
    multimedia,
    rutasOrigen: manifestOriginal.rutasOrigen || [],
    sesiones: manifestOriginal.sesiones || [],
    pausasDetectadas: manifestOriginal.pausasDetectadas || []
  };

  if (salud) {
    const zonas = {
      calentamiento: salud.zone_light || '00:00:00',
      quema_grasas: salud.zone_light || '00:00:00',
      aerobico: salud.zone_aerobic || '00:00:00',
      anaerobico: salud.zone_anaerobic || '00:00:00',
      limite_vo2: salud.zone_vo2max || '00:00:00'
    };
    const intervalos = parseJsonSeguro(salud.tramos_data) || [];
    const saludJson = {
      version: 2,
      source: 'Travel',
      device: salud.user_name || null,
      totales: {
        distanciaKm: salud.distance_km, distanciaMetros: Math.round((salud.distance_km || 0) * 1000),
        pasos: salud.steps, pasosMedidos: salud.steps, pasosEstimados: 0,
        caloriasActivas: salud.calories_active, fcMedia: salud.hr_avg, fcMax: salud.hr_max,
        cadenciaMedia: salud.cadence_avg, zancadaMedia: salud.stride_avg_cm
      },
      duracionFormateada: salud.duration_total, duration_total: salud.duration_total,
      ritmoMedio: salud.pace_avg, pace_avg: salud.pace_avg,
      caloriasTotales: salud.calories_total, calories_total: salud.calories_total,
      frecuenciaCardiacaMedia: salud.hr_avg, frecuenciaCardiacaMaxima: salud.hr_max,
      heart_rate: { avg_lpm: salud.hr_avg, max_lpm: salud.hr_max, avg_bpm: salud.hr_avg, max_bpm: salud.hr_max, zones: zonas },
      cadenciaMedia: salud.cadence_avg, zancadaMedia: salud.stride_avg_cm,
      intervalos: intervalos.length ? intervalos : (splits.length ? [{
        inicio: salud.date_walk, fin: null,
        distanciaKm: salud.distance_km, pasos: salud.steps, calorias: salud.calories_active,
        splits: splits.map(s => ({ km: s.km_number, pace: s.pace }))
      }] : []),
      splits: splits.map(s => ({ km: s.km_number, pace: s.pace }))
    };
    ficheros.push({ ruta: 'salud.json', buffer: Buffer.from(JSON.stringify(saludJson, null, 2)) });
  }

  ficheros.push({ ruta: 'manifest.json', buffer: Buffer.from(JSON.stringify(manifest, null, 2)) });
  ficheros.push({ ruta: 'estadisticas.json', buffer: Buffer.from(JSON.stringify(estadisticas, null, 2)) });

  if (!fila.rutaVisualSession) avisos.push('Sin mapa de alta fidelidad: el recorrido se dibuja desde el GPX.');
  return { nivel: 'B', carpeta: nombreCarpeta, manifest, ficheros, avisos, viajeId: fila.viajePrevistoId };
}

/** Cierra el paquete con el fichero de origen y calcula tamaños y nombres definitivos. */
function cerrar(actividadId, base, fila) {
  const origen = {
    actividadId: Number(actividadId),
    viajeId: base.viajeId,
    nivel: base.nivel,
    exportadoAt: fila.fechaActualizacion || fila.fechaCreacion || null
  };
  base.ficheros = base.ficheros.filter(f => f.ruta !== 'travel_origen.json');
  base.ficheros.push({ ruta: 'travel_origen.json', buffer: Buffer.from(JSON.stringify(origen, null, 2)) });
  base.ficheros.sort((a, b) => a.ruta.localeCompare(b.ruta));
  base.ficheros.forEach((f, n) => {
    f.n = n;
    if (f.buffer) f.bytes = f.buffer.length;
  });
  const bytes = base.ficheros.reduce((acc, f) => acc + f.bytes, 0);
  return {
    success: true,
    version: 1,
    actividadId: Number(actividadId),
    viajeId: base.viajeId,
    nivel: base.nivel,
    carpeta: base.carpeta,
    titulo: base.manifest.nombre || base.carpeta,
    fecha: base.manifest.fecha || (base.manifest.estadisticas && base.manifest.estadisticas.fecha) || null,
    bytes,
    avisos: base.avisos,
    ficheros: base.ficheros,
    exportadoEn: Date.now()
  };
}

/**
 * Devuelve el paquete de una actividad (con caché de 5 min) o null si no es exportable.
 * Lanza error con status 404 si la actividad no existe.
 */
async function paquete(actividadId, db) {
  const id = Number(actividadId);
  const previo = cache.get(id);
  if (previo && Date.now() - previo.creado < TTL_MS) return previo.paquete;

  const fila = await db.get(
    `SELECT a.*, (SELECT COUNT(*) FROM segments s WHERE s.actividadId = a.id) AS segmentos
     FROM actividades a WHERE a.id = ?`, [id]);
  if (!fila) {
    const err = new Error('La actividad no existe en Travel');
    err.status = 404;
    throw err;
  }
  fila.rutaManifestAbs = resolverSubida(fila.rutaManifest);
  fila.rutaEstadisticasAbs = resolverSubida(fila.rutaEstadisticas);
  const copiaExiste = fs.existsSync(path.join(EXTRAS_DIR, String(id)));

  let base = null;
  if (copiaExiste) {
    base = construirNivelA(id, fila);
  } else if (resolverSubida(fila.rutaGpxCompleto) && fila.rutaManifestAbs) {
    base = await construirNivelB(id, fila, db);
  }
  const paqueteFinal = base ? cerrar(id, base, fila) : { success: false, exportable: false, nivel: 'C',
    motivo: 'Esta actividad no tiene recorrido GPX: no hay nada que exportar.' };
  cache.set(id, { creado: Date.now(), paquete: paqueteFinal });
  return paqueteFinal;
}

function resumen(paq) {
  if (!paq.ficheros) return { exportable: false, nivel: 'C', motivo: paq.motivo, bytes: 0, ficheros: 0 };
  return { exportable: true, nivel: paq.nivel, motivo: null, bytes: paq.bytes, ficheros: paq.ficheros.length, avisos: paq.avisos };
}

/** Fichero n del paquete en disco o en memoria. */
function ficheroDePaquete(paq, n) {
  const f = paq.ficheros[n];
  if (!f) return null;
  return f.buffer ? { buffer: f.buffer, ruta: f.ruta } : { abs: f.abs, ruta: f.ruta, bytes: f.bytes };
}

module.exports = { paquete, resumen, ficheroDePaquete, UPLOADS_DIR };
