// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// CARGAR VARIABLES DE ENTORNO
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
require('dotenv').config();

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// IMPORTAR DEPENDENCIAS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
const fs = require('fs');
const ExifParser = require('exif-parser');
const { promisify } = require('util');
const readFileAsync = promisify(fs.readFile);
const { exiftool } = require('exiftool-vendored');
const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const cors = require('cors');
const bodyParser = require('body-parser');
const path = require('path');
const multer = require('multer');
const axios = require('axios');
const { exec } = require('child_process'); // ⬅️ NUEVO: Para ejecutar ffmpeg y stt local
const ffmpegStatic = require('ffmpeg-static');
const FFMPEG_BIN = ffmpegStatic ? `"${ffmpegStatic}"` : 'ffmpeg';
console.log('🎬 [FFMPEG] Binario de ffmpeg configurado en:', FFMPEG_BIN);

// Lock para procesos de transcripción activos (evitar duplicados)
const procesosTranscripcionActivos = new Set();

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// MÓDULO 6: CLIENTE GEMINI AI STUDIO (PLANIFICADOR DE VIAJES)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
const PlanificadorViajesIAService = require('./backend-services/planificador-viajes-ia.service');

// Inicializar servicio de planificación con Gemini 3.6 Flash
const planificadorViajesIA = new PlanificadorViajesIAService();

console.log('🤖 Cliente Gemini 3.6 Flash (Planificador de Viajes) inicializado');
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// MÓDULO 6: SEGURIDAD - RATE LIMITING Y LÍMITES DE TOKENS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
const rateLimit = require('express-rate-limit');

// 1. RATE LIMITING: Limitar peticiones a endpoints de IA (60 cada 15 min - Gratuito Google AI Studio)
const iaRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: {
    error: 'Demasiadas peticiones a la IA',
    detalles: 'Por favor, espera unos minutos antes de volver a intentar',
    reintentar_en: '15 minutos'
  },
  standardHeaders: true,
  legacyHeaders: false,
  // Arreglado para IPv6
  handler: (req, res) => {
    console.log(`⚠️ [RATE LIMIT] IP bloqueada temporalmente: ${req.ip}`);
    res.status(429).json({
      error: 'Demasiadas peticiones a la IA',
      mensaje: 'Has alcanzado el límite de peticiones cada 15 minutos',
      reintentar_en_segundos: 900,
      ip: req.ip
    });
  }
});


console.log('🛡️ Rate limiting configurado: 60 peticiones cada 15 minutos');


// 2. LÍMITE DE TOKENS POR SESIÓN (100,000 tokens máximo con Gemini)
const MAX_TOKENS_POR_SESION = 100000;

/**
 * Middleware para verificar el consumo de tokens de una sesión
 */
async function verificarLimiteTokens(req, res, next) {
  const { sessionId } = req.body;

  if (!sessionId) {
    return next();
  }

  try {
    const resultado = await dbQuery.get(
      'SELECT SUM(tokens_usados) as total FROM conversaciones_ia WHERE sessionId = ?',
      [sessionId]
    );

    const tokensConsumidos = resultado?.total || 0;

    if (tokensConsumidos >= MAX_TOKENS_POR_SESION) {
      console.log(`⚠️ [TOKENS] Sesión ${sessionId.substring(0, 8)} excedió límite: ${tokensConsumidos}/${MAX_TOKENS_POR_SESION}`);

      return res.status(429).json({
        error: 'Límite de tokens excedido',
        mensaje: `Esta sesión ha consumido ${tokensConsumidos} tokens de un máximo de ${MAX_TOKENS_POR_SESION}`,
        tokens_consumidos: tokensConsumidos,
        tokens_maximos: MAX_TOKENS_POR_SESION,
        accion: 'Inicia una nueva sesión para continuar conversando'
      });
    }

    req.tokensConsumidos = tokensConsumidos;
    req.tokensRestantes = MAX_TOKENS_POR_SESION - tokensConsumidos;

    console.log(`📊 [TOKENS] Sesión ${sessionId.substring(0, 8)}: ${tokensConsumidos}/${MAX_TOKENS_POR_SESION} (${req.tokensRestantes} restantes)`);

    next();
  } catch (error) {
    console.error('❌ Error verificando límite de tokens:', error.message);
    next();
  }
}

console.log(`🎯 Límite de tokens por sesión: ${MAX_TOKENS_POR_SESION}`);
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

// Crear una instancia de la aplicación Express
const app = express();


// (Preflight options handling delegada completamente al middleware global cors())

// Aquí va tu configuración CORS existente...

// ----------------------------
// CORS y cabeceras de seguridad
// ----------------------------

// 1. Configuración CORS DINÁMICA
const allowedOrigins = [
  'http://localhost:4200',
  'https://localhost:4200',
  'http://localhost:3000',
  'https://b089c8b77672.ngrok-free.app',
  'https://d0bdb7a970da.ngrok-free.app'
];

app.use(cors({
  origin: function (origin, callback) {
    console.log('🔧 [CORS] Origen recibido:', origin);
    if (!origin) {
      console.log('✅ [CORS] Sin origen: permitido');
      return callback(null, true);
    }

    // ✅ NUEVO: Permitir cualquier IP de red local (192.168.x.x, 10.x.x.x, 172.16-31.x.x)
    if (/^https?:\/\/(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2[0-9]|3[0-1])\.\d+\.\d+):\d+$/.test(origin)) {
      console.log('✅ [CORS] Red local permitida:', origin);
      return callback(null, true);
    }

    if (allowedOrigins.includes(origin)) {
      console.log('✅ [CORS] Origen permitido (lista blanca):', origin);
      return callback(null, true);
    }
    if (/^https:\/\/.*\.ngrok(-free)?\.app$/.test(origin)) {
      console.log('✅ [CORS] Origen permitido (ngrok):', origin);
      return callback(null, true);
    }
    // App Android AudioPhoto (Capacitor sirve la web en https://localhost)
    if (origin === 'https://localhost' || origin === 'http://localhost' || origin === 'capacitor://localhost') {
      console.log('✅ [CORS] App móvil permitida:', origin);
      return callback(null, true);
    }
    if (/^https:\/\/.*\.ngrok\.io$/.test(origin)) {
      console.log('✅ [CORS] Origen permitido (ngrok.io):', origin);
      return callback(null, true);
    }
    console.log('❌ [CORS] Origen bloqueado:', origin);
    callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'Accept',
    'Origin',
    'X-Requested-With',
    'ngrok-skip-browser-warning'
  ]
}));

// ✅ NUEVO: Interceptor global para asegurar que TODAS las respuestas incluyan cabeceras CORS
app.use((req, res, next) => {
  const origin = req.headers.origin;

  // Solo añadir cabeceras si hay un origen
  if (origin) {
    // Verificar si el origen está permitido
    const isLocalNetwork = /^https?:\/\/(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2[0-9]|3[0-1])\.\d+\.\d+):\d+$/.test(origin);
    const isAllowedOrigin = allowedOrigins.includes(origin);
    const isNgrok = /^https:\/\/.*\.ngrok(-free)?\.app$/.test(origin) || /^https:\/\/.*\.ngrok\.io$/.test(origin);

    if (isLocalNetwork || isAllowedOrigin || isNgrok || !origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept, Origin, X-Requested-With, ngrok-skip-browser-warning');
      res.setHeader('Access-Control-Allow-Credentials', 'true');

      console.log(`✅ [GLOBAL CORS] Cabeceras añadidas para: ${origin}`);
    }
  }

  next();
});

// 2. Evitar la página de advertencia de ngrok
app.use((req, res, next) => {
  res.set('ngrok-skip-browser-warning', '1');
  next();
});

// 3. Content Security Policy (CSP)
app.use((req, res, next) => {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self' https://www.gstatic.com https://fonts.googleapis.com https://translate.googleapis.com; " +
    "script-src 'self' 'unsafe-inline' https://www.gstatic.com https://translate.googleapis.com; " +
    "style-src 'self' 'unsafe-inline' https://www.gstatic.com https://fonts.googleapis.com; " +
    "img-src 'self' data: blob:; " +
    "font-src 'self' https://fonts.gstatic.com; " +
    "connect-src 'self' http://192.168.1.18:3000 https://*.ngrok-free.app https://*.ngrok.io; " +
    "frame-src 'self';"
  );
  next();
});

// 4. Logging de requests
app.use((req, res, next) => {
  console.log('🌐 Request recibida - Origen:', req.headers.origin, 'Path:', req.path);
  next();
});

// 5. Parseo del cuerpo
// ✅ Solo usar bodyParser para JSON y URL-encoded, NO para multipart
app.use((req, res, next) => {
  const contentType = req.headers['content-type'] || '';

  // Si es multipart/form-data, dejar que multer lo maneje
  if (contentType.includes('multipart/form-data')) {
    return next();
  }

  // Para todo lo demás, usar bodyParser
  bodyParser.json({ limit: '50mb' })(req, res, () => {
    bodyParser.urlencoded({ limit: '50mb', extended: true })(req, res, next);
  });
});

// ✅ Servir archivos estáticos desde "uploads"
const uploadsPath = path.join(process.cwd(), 'uploads');
if (!fs.existsSync(uploadsPath)) {
  fs.mkdirSync(uploadsPath, { recursive: true });
  console.log('✅ Carpeta uploads creada:', uploadsPath);
}

console.log('📁 Sirviendo archivos estáticos desde:', uploadsPath);
app.use('/uploads', cors(), express.static(uploadsPath));

// Servir assets estáticos tanto en dev como en prod con CORS
const assetsPath = path.join(__dirname, '../../src/assets');
if (fs.existsSync(assetsPath)) {
  console.log('📁 Sirviendo assets estáticos desde:', assetsPath);
  app.use('/assets', cors(), express.static(assetsPath));
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// MÓDULO: SALUD Y RENDIMIENTO FÍSICO (100% AISLADO)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
app.use('/api/health', cors(), require('./backend-services/health/health.router'));

// PUENTE AUDIOPHOTO → TRAVEL (endpoints nuevos; /import-tracking no se modifica)
app.use('/api/travel-bridge', cors(), require('./backend-services/travel-bridge/travel-bridge.router'));
// ESTADÍSTICAS DE ACTIVIDAD (solo lectura, desde 01-09-2026)
app.use('/api/estadisticas', cors(), require('./backend-services/estadisticas/estadisticas.router'));

// Configurar la base de datos SQLite
const db = new sqlite3.Database('./viajes.db', (err) => {
  if (err) {
    console.error('❌ Error al conectar con la base de datos SQLite:', err.message);
  } else {
    console.log('✅ Conectado a la base de datos SQLite');
    // Activar soporte para claves foráneas (activación por conexión)
    db.run('PRAGMA foreign_keys = ON', (pragmaErr) => {
      if (pragmaErr) console.error('❌ Error habilitando foreign keys:', pragmaErr.message);
      else console.log('🛡️ Soporte para claves foráneas ACTIVADO (Cascading habilitado)');
    });
    db.run("ALTER TABLE actividades ADD COLUMN distanciaGpsOriginal REAL", () => {});
    db.run("ALTER TABLE actividades ADD COLUMN pasosGpsOriginal INTEGER", () => {});
  }
});

// Inicializar servicio de geocodificación con proxy y caché SQLite/RAM
const GeocodificacionBackendService = require('./backend-services/geocodificacion.backend.service');
const geocodificacionBackend = new GeocodificacionBackendService(db);

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ENDPOINTS GEOCODIFICACIÓN (PROXY + CACHÉ PERSISTENTE DE 2 NIVELES)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
app.get('/api/geocodificacion/reverse', cors(), async (req, res) => {
  try {
    const { lat, lon, lng, zoom, addressdetails } = req.query;
    const l = lat;
    const lo = lon != null ? lon : lng;
    if (l == null || lo == null) {
      return res.status(400).json({ error: 'Parámetros lat y lon/lng requeridos' });
    }

    const resultado = await geocodificacionBackend.reverseGeocode({
      lat: l,
      lon: lo,
      zoom: zoom ? parseInt(zoom, 10) : 18,
      addressdetails: addressdetails !== undefined ? parseInt(addressdetails, 10) : 1,
      lang: req.query['accept-language'] || 'es'
    });

    res.json(resultado || {});
  } catch (error) {
    console.error('❌ Error en /api/geocodificacion/reverse:', error);
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/geocodificacion/search', cors(), async (req, res) => {
  try {
    const { q, limit, addressdetails } = req.query;
    if (!q) {
      return res.json([]);
    }

    const resultado = await geocodificacionBackend.searchGeocode({
      q,
      limit: limit ? parseInt(limit, 10) : 5,
      addressdetails: addressdetails !== undefined ? parseInt(addressdetails, 10) : 1,
      lang: req.query['accept-language'] || 'es'
    });

    res.json(resultado || []);
  } catch (error) {
    console.error('❌ Error en /api/geocodificacion/search:', error);
    res.status(500).json({ error: error.message });
  }
});

// Helper para promesas de SQLite
const dbQuery = {
  get: (sql, params) => new Promise((resolve, reject) => db.get(sql, params, (err, row) => err ? reject(err) : resolve(row))),
  all: (sql, params) => new Promise((resolve, reject) => db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows))),
  run: (sql, params) => new Promise((resolve, reject) => db.run(sql, params, function (err) { err ? reject(err) : resolve(this) }))
};

/**
 * Extrae la hora local formateada (HH:mm:ss) respetando la zona horaria del cliente (Europe/Madrid)
 * a partir de una fecha ISO / timestamp / Date o directamente del nombre de archivo.
 */
function extraerHoraCapturaLocal(fechaVal, nombreArchivo = '', fallbackDisplay = null) {
  // 1. Si el nombre del archivo contiene explícitamente YYYYMMDD_HHMMSS (hora local de la cámara)
  if (nombreArchivo) {
    const matchFmt = nombreArchivo.match(/(?:IMG_|VID_|VIDEO_|JPEG_)?(?:\d{4})[-_]?(\d{2})[-_]?(\d{2})[T_](\d{2})[-_]?(\d{2})[-_]?(\d{2})/i);
    if (matchFmt) {
      const [_, m, d, h, min, s] = matchFmt;
      const numH = parseInt(h, 10), numMin = parseInt(min, 10), numS = parseInt(s, 10);
      if (numH >= 0 && numH <= 23 && numMin >= 0 && numMin <= 59 && numS >= 0 && numS <= 59) {
        return `${String(numH).padStart(2, '0')}:${String(numMin).padStart(2, '0')}:${String(numS).padStart(2, '0')}`;
      }
    }
  }

  // 2. Si fechaVal es un Date o string ISO / timestamp convertible, convertir a hora local en Europe/Madrid
  if (fechaVal) {
    const d = new Date(fechaVal);
    if (!isNaN(d.getTime())) {
      return d.toLocaleTimeString('es-ES', {
        timeZone: 'Europe/Madrid',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      });
    }
  }

  // 3. Si viene un fallbackDisplay válido (ej. HH:mm o HH:mm:ss)
  if (fallbackDisplay && typeof fallbackDisplay === 'string') {
    const trimmed = fallbackDisplay.trim();
    if (/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(trimmed)) {
      return trimmed.length === 5 ? `${trimmed}:00` : trimmed;
    }
  }

  return '12:00:00';
}

// Configuración multer para subir archivos
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadsPath);  // Usa la ruta absoluta que ya tienes
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, uniqueSuffix + ext);
  }
});
const upload = multer({
  storage,
  limits: {
    fileSize: 500 * 1024 * 1024, // ✅ 500 MB por archivo
    files: 100, // ✅ Máximo 100 archivos
    fieldSize: 500 * 1024 * 1024, // ✅ 500 MB para campos
    parts: 200 // ✅ Partes totales (archivos + campos)
  }
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// TABLA CONVERSACIONES_IA (NUEVA)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
db.run(`
    CREATE TABLE IF NOT EXISTS conversaciones_ia (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sessionId TEXT NOT NULL,
      rol TEXT NOT NULL CHECK(rol IN ('user', 'assistant', 'system')),
      mensaje TEXT NOT NULL,
      tokens_usados INTEGER DEFAULT 0,
      modelo TEXT,
      tiempo_respuesta INTEGER,
      datos_estructurados TEXT,
      tipo_interaccion TEXT DEFAULT 'planificacion',
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
console.log('✅ Tabla conversaciones_ia creada o ya existe.');

// Crear índice para búsquedas rápidas por sesión
db.run(`
    CREATE INDEX IF NOT EXISTS idx_conversaciones_sessionId 
    ON conversaciones_ia(sessionId)
  `);
console.log('✅ Índice de conversaciones_ia creado.');


// Crear la tabla de "viajes" (si no existe)
// Crear tabla de viajes con campo de imagen y audio
db.run(`
    CREATE TABLE IF NOT EXISTS viajes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT,
      destino TEXT,
      fecha_inicio TEXT,
      fecha_fin TEXT,
      imagen TEXT,
      audio TEXT,
      descripcion TEXT
    )
`, (err) => {
  if (err) {
    console.error('❌ Error al crear tabla viajes:', err.message);
  } else {
    console.log('✅ Tabla viajes verificada/creada');
    migrarColumnasUbicacionViajes();
  }
});

function migrarColumnasUbicacionViajes() {
  db.all(`PRAGMA table_info(viajes)`, [], async (err, rows) => {
    if (err) {
      console.error('❌ Error consultando columnas de viajes:', err.message);
      return;
    }

    const columnasActuales = new Set((rows || []).map(col => col.name));
    const columnasObjetivo = [
      { name: 'lat_representativa', sqlType: 'REAL' },
      { name: 'lng_representativa', sqlType: 'REAL' },
      { name: 'metodo_calculo', sqlType: 'TEXT' },
      { name: 'estado', sqlType: "TEXT DEFAULT 'planificado'" },
      { name: 'en_viaje_de', sqlType: "TEXT DEFAULT '🏖️ Vacaciones'" },
      { name: 'desglose_transporte', sqlType: "TEXT DEFAULT '[]'" },
      { name: 'desglose_actividades', sqlType: "TEXT DEFAULT '[]'" },
      { name: 'total_segundos_caminando', sqlType: 'INTEGER DEFAULT 0' },
      { name: 'total_pasos_caminando', sqlType: 'INTEGER DEFAULT 0' },
      { name: 'total_km_caminando', sqlType: 'REAL DEFAULT 0' }
    ];

    for (const columna of columnasObjetivo) {
      if (columnasActuales.has(columna.name)) continue;

      try {
        await dbQuery.run(`ALTER TABLE viajes ADD COLUMN ${columna.name} ${columna.sqlType}`, []);
        console.log(`✅ Columna migrada en viajes: ${columna.name}`);
      } catch (migrationError) {
        console.error(`❌ Error migrando columna ${columna.name}:`, migrationError.message);
      }
    }
  });
}

// Crear la tabla de "ItinerarioGeneral" (si no existe)
db.run(
  `CREATE TABLE IF NOT EXISTS ItinerarioGeneral (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    viajePrevistoId INTEGER NOT NULL,
    fechaInicio TEXT NOT NULL,
    fechaFin TEXT NOT NULL,
    duracionDias INTEGER NOT NULL,
    destinosPorDia TEXT NOT NULL,
    descripcionGeneral TEXT,
    horaInicio TEXT,
    horaFin TEXT,
    climaGeneral TEXT,
    tipoDeViaje TEXT,
    FOREIGN KEY (viajePrevistoId) REFERENCES viajes(id) ON DELETE CASCADE
  )`,
  (err) => {
    if (err) {
      console.error("❌ Error al crear la tabla ItinerarioGeneral:", err.message);
    } else {
      console.log("✅ Tabla ItinerarioGeneral creada o ya existe.");
    }
  }
);

// Crear la tabla TiposActividad
db.run(
  `CREATE TABLE IF NOT EXISTS TiposActividad (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  descripcion TEXT
)`,
  (err) => {
    if (err) {
      console.error("❌ Error al crear la tabla TiposActividad:", err.message);
    } else {
      console.log("✅ Tabla TiposActividad creada o ya existe.");
    }
  }
);

// Crear la tabla ActividadesDisponibles
db.run(
  `CREATE TABLE IF NOT EXISTS ActividadesDisponibles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tipoActividadId INTEGER NOT NULL,
    descripcion TEXT NOT NULL,
    FOREIGN KEY (tipoActividadId) REFERENCES TiposActividad(id) ON DELETE CASCADE
  )`,
  (err) => {
    if (err) {
      console.error("❌ Error al crear la tabla ActividadesDisponibles:", err.message);
    } else {
      console.log("✅ Tabla ActividadesDisponibles creada o ya existe.");
    }
  }
);

// Crear la tabla actividades
db.run(
  `CREATE TABLE IF NOT EXISTS actividades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    viajePrevistoId INTEGER NOT NULL,
    itinerarioId INTEGER NOT NULL,
    tipoActividadId INTEGER NOT NULL,
    actividadDisponibleId INTEGER,
    nombre TEXT,
    descripcion TEXT,
    horaInicio TEXT NOT NULL,
    horaFin TEXT NOT NULL,
    
    -- ✨ NUEVO: Estadísticas del recorrido GPS (del manifest.json)
    distanciaKm DECIMAL DEFAULT 0,
    distanciaMetros INTEGER DEFAULT 0,
    duracionSegundos INTEGER DEFAULT 0,
    duracionFormateada TEXT,
    velocidadMediaKmh DECIMAL DEFAULT 0,
    velocidadMaximaKmh DECIMAL DEFAULT 0,
    velocidadMinimaKmh DECIMAL DEFAULT 0,
    calorias INTEGER DEFAULT 0,
    pasosEstimados INTEGER DEFAULT 0,
    puntosGPS INTEGER DEFAULT 0,
    perfilTransporte TEXT,
    
    -- ✨ NUEVO: Referencias a archivos generales del recorrido
    rutaGpxCompleto TEXT,
    rutaMapaCompleto TEXT,
    rutaManifest TEXT,
    rutaEstadisticas TEXT,
    rutaVisualSession TEXT,
    
    -- Timestamps (se establecen en código Node.js, no con DEFAULT)
    fechaCreacion TEXT DEFAULT NULL,
    fechaActualizacion TEXT DEFAULT NULL,
    
    FOREIGN KEY (viajePrevistoId) REFERENCES viajes(id) ON DELETE CASCADE,
    FOREIGN KEY (itinerarioId) REFERENCES ItinerarioGeneral(id) ON DELETE CASCADE,
    FOREIGN KEY (tipoActividadId) REFERENCES TiposActividad(id),
    FOREIGN KEY (actividadDisponibleId) REFERENCES ActividadesDisponibles(id)
  )`,
  (err) => {
    if (err) {
      console.error("❌ Error al crear la tabla actividades:", err.message);
    } else {
      console.log("✅ Tabla actividades creada o ya existe (con campos de estadísticas y archivos generales).");
    }
  }
);


// Crear la tabla archivos (archivos subidos por el usuario para cada actividad)
db.run(
  `CREATE TABLE IF NOT EXISTS archivos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actividadId INTEGER,                               -- ⬅️ Quitamos NOT NULL para permitir "sin asignar"
    tipo TEXT CHECK(tipo IN ('foto', 'video', 'audio', 'texto', 'imagen')) NOT NULL,
    nombreArchivo TEXT NOT NULL,
    rutaArchivo TEXT NOT NULL,
    descripcion TEXT,
    fechaCreacion TEXT DEFAULT (datetime('now')),
    fechaActualizacion TEXT DEFAULT (datetime('now')),
    horaCaptura TEXT,                                 -- ⬅️ Nuevo campo para guardar la hora (HH:mm)
    version INTEGER DEFAULT 1,
    geolocalizacion TEXT,
    metadatos TEXT,
    urlPoster TEXT,
    FOREIGN KEY (actividadId) REFERENCES actividades(id) ON DELETE CASCADE
  )`,
  (err) => {
    if (err) {
      console.error("❌ Error al crear la tabla archivos:", err.message);
    } else {
      console.log("✅ Tabla archivos verificada/creada.");

      // ✅ MIGRACIÓN: Eliminar NOT NULL de actividadId si existe
      db.all("PRAGMA table_info(archivos)", (err, columns) => {
        if (err) return;
        const col = columns.find(c => c.name === 'actividadId');
        if (col && col.notnull === 1) {
          console.log("🔄 Migrando tabla archivos para permitir actividadId NULL...");
          // SQLite no permite quitar NOT NULL con ALTER TABLE simplemente. 
          // Hay que recrear la tabla o confiar en que no de problemas si solo insertamos NULLs.
          // En SQLite, NOT NULL se puede relajar a veces, pero lo más seguro es recrear si es crítico.
          // Intentaremos un truco: si insertamos NULL y falla, informaremos. 
          // Pero la definición CREATE TABLE arriba ya lo arreglará para nuevas BDs.
          // Para existentes, haremos la migración formal:
          const migrationSql = [
            'PRAGMA foreign_keys=OFF;',
            'BEGIN TRANSACTION;',
            'CREATE TABLE archivos_new AS SELECT * FROM archivos;',
            'DROP TABLE archivos;',
            `CREATE TABLE archivos (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              actividadId INTEGER,
              tipo TEXT CHECK(tipo IN ('foto', 'video', 'audio', 'texto', 'imagen')) NOT NULL,
              nombreArchivo TEXT NOT NULL,
              rutaArchivo TEXT NOT NULL,
              descripcion TEXT,
              fechaCreacion TEXT DEFAULT (datetime('now')),
              fechaActualizacion TEXT DEFAULT (datetime('now')),
              horaCaptura TEXT,
              version INTEGER DEFAULT 1,
              geolocalizacion TEXT,
              metadatos TEXT,
              urlPoster TEXT,
              FOREIGN KEY (actividadId) REFERENCES actividades(id) ON DELETE CASCADE
            );`,
            'INSERT INTO archivos (id, actividadId, tipo, nombreArchivo, rutaArchivo, descripcion, fechaCreacion, fechaActualizacion, horaCaptura, version, geolocalizacion, metadatos) SELECT id, actividadId, tipo, nombreArchivo, rutaArchivo, descripcion, fechaCreacion, fechaActualizacion, horaCaptura, version, geolocalizacion, metadatos FROM archivos_new;',
            'DROP TABLE archivos_new;',
            'COMMIT;',
            'PRAGMA foreign_keys=ON;'
          ];

          // Ejecutamos la migración secuencialmente
          const runMigration = async () => {
            try {
              for (const sql of migrationSql) {
                await dbQuery.run(sql);
              }
              console.log("✅ Migración de tabla archivos completada con éxito.");
            } catch (migErr) {
              console.error("❌ Error en migración de archivos:", migErr.message);
              await dbQuery.run('ROLLBACK;').catch(() => { });
            }
          };
          runMigration();
        }
      });

      // ✅ MIGRACIÓN 2026: Añadir urlPoster si no existe
      db.all("PRAGMA table_info(archivos)", (err, columns) => {
        if (err) return;
        if (!columns.some(c => c.name === 'urlPoster')) {
          console.log("🔄 [MIGRACIÓN] Añadiendo columna urlPoster a la tabla archivos...");
          db.run("ALTER TABLE archivos ADD COLUMN urlPoster TEXT", (err) => {
            if (err) console.error("❌ Error añadiendo urlPoster:", err.message);
            else console.log("✅ Columna urlPoster añadida con éxito.");
          });
        }
      });

      // ✅ MIGRACIÓN 2026: Añadir transcripcion_raw si no existe
      db.all("PRAGMA table_info(archivos)", (err, columns) => {
        if (err) return;
        if (!columns.some(c => c.name === 'transcripcion_raw')) {
          console.log("🔄 [MIGRACIÓN] Añadiendo columna transcripcion_raw a la tabla archivos...");
          db.run("ALTER TABLE archivos ADD COLUMN transcripcion_raw TEXT", (err) => {
            if (err) console.error("❌ Error añadiendo transcripcion_raw:", err.message);
            else console.log("✅ Columna transcripcion_raw añadida con éxito.");
          });
        }
      });

      // ✅ MIGRACIÓN 2026: Añadir seleccionado_video si no existe
      db.all("PRAGMA table_info(archivos)", (err, columns) => {
        if (err) return;
        if (!columns.some(c => c.name === 'seleccionado_video')) {
          console.log("🔄 [MIGRACIÓN] Añadiendo columna seleccionado_video a la tabla archivos...");
          db.run("ALTER TABLE archivos ADD COLUMN seleccionado_video INTEGER DEFAULT 0", (err) => {
            if (err) console.error("❌ Error añadiendo seleccionado_video:", err.message);
            else console.log("✅ Columna seleccionado_video añadida con éxito.");
          });
        }
      });

      // ✅ TABLA 1:N VÍDEOS DE SUBTRAMOS (Travel Memory)
      db.run(`
        CREATE TABLE IF NOT EXISTS actividades_videos_subtramos (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          id_actividad INTEGER NOT NULL,
          id_parada_origen INTEGER NOT NULL,
          id_parada_destino INTEGER NOT NULL,
          url_video TEXT NOT NULL,
          fechaCreacion TEXT,
          FOREIGN KEY (id_actividad) REFERENCES actividades(id) ON DELETE CASCADE
        )
      `, (err) => {
        if (err) console.error("❌ Error creando tabla actividades_videos_subtramos:", err.message);
        else {
          db.run(`
            CREATE UNIQUE INDEX IF NOT EXISTS idx_subtramo_origen_destino 
            ON actividades_videos_subtramos (id_actividad, id_parada_origen, id_parada_destino)
          `);
        }
      });
    }
  }
);

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// FIX DUPLICADOS 2026 — Migración anti-duplicados en tabla archivos
// Clave de unicidad: (actividadId, nombreArchivo)
// - Limpia duplicados existentes (conserva el registro más antiguo)
// - Crea UNIQUE INDEX para prevenir futuros duplicados
// - NULL actividadId NO se ve afectado (SQLite: NULL != NULL en UNIQUE)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
(async () => {
  try {
    // Paso 1: Limpiar duplicados existentes (conservar el registro con menor id por grupo)
    const dupsExistentes = await dbQuery.all(`
      SELECT id FROM archivos
      WHERE actividadId IS NOT NULL
      AND id NOT IN (
        SELECT MIN(id) FROM archivos
        WHERE actividadId IS NOT NULL
        GROUP BY actividadId, nombreArchivo
      )
      AND EXISTS (
        SELECT 1 FROM archivos a2
        WHERE a2.actividadId = archivos.actividadId
        AND a2.nombreArchivo = archivos.nombreArchivo
        AND a2.id < archivos.id
      )
    `);

    if (dupsExistentes.length > 0) {
      const ids = dupsExistentes.map(d => d.id).join(',');
      await dbQuery.run(`DELETE FROM archivos WHERE id IN (${ids})`);
      console.log(`🔄 [FIX DUPLICADOS 2026] ${dupsExistentes.length} registros duplicados eliminados (conservado el más antiguo por grupo).`);
    } else {
      console.log('✅ [FIX DUPLICADOS 2026] No se encontraron duplicados existentes.');
    }

    // Paso 2: Crear índice UNIQUE para prevenir futuros duplicados
    await dbQuery.run(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_archivos_actividad_nombre
      ON archivos(actividadId, nombreArchivo)
    `);
    console.log('✅ [FIX DUPLICADOS 2026] Índice UNIQUE (actividadId, nombreArchivo) creado/verificado.');

  } catch (error) {
    console.error('❌ [FIX DUPLICADOS 2026] Error en migración anti-duplicados:', error.message);
  }
})();


// Crear la tabla archivos_asociados (textos y audios asociados a fotos, videos o imágenes)
db.run(
  `CREATE TABLE IF NOT EXISTS archivos_asociados (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    archivoPrincipalId INTEGER NOT NULL,
    tipo TEXT NOT NULL,
    nombreArchivo TEXT NOT NULL,
    rutaArchivo TEXT NOT NULL,
    descripcion TEXT,
    fechaCreacion TEXT DEFAULT (datetime('now')),
    fechaActualizacion TEXT DEFAULT (datetime('now')),
    version INTEGER DEFAULT 1,
    FOREIGN KEY (archivoPrincipalId) REFERENCES archivos(id) ON DELETE CASCADE
  )`,
  (err) => {
    if (err) {
      console.error("❌ Error al crear la tabla archivos_asociados:", err.message);
    } else {
      console.log("✅ Tabla archivos_asociados creada o ya existe.");
    }
  }
);

// Tabla para historial y rollback de unificaciones de viajes por destino
db.run(`
  CREATE TABLE IF NOT EXISTS historial_unificaciones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fechaCreacion TEXT DEFAULT (datetime('now')),
    destino TEXT,
    snapshotJson TEXT NOT NULL,
    estado TEXT DEFAULT 'APLICADO'
  )
`, (err) => {
  if (err) {
    console.error("❌ Error al crear tabla historial_unificaciones:", err.message);
  } else {
    console.log("✅ Tabla historial_unificaciones verificada/creada.");
  }
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// MÓDULO 1: TABLAS VIAJES FUTUROS (PLANIFICACIÓN CON IA)
// Fecha: 2026-01-31
// Insertar DESPUÉS de la creación de archivos_asociados
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 1. TABLA: viajes_futuros
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

db.run(`
  CREATE TABLE IF NOT EXISTS viajes_futuros (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre TEXT NOT NULL,
    destino TEXT,
    fecha_inicio TEXT NOT NULL,
    fecha_fin TEXT NOT NULL,
    imagen TEXT,
    audio TEXT,
    descripcion TEXT,
    estado TEXT DEFAULT 'planificado' CHECK(estado IN ('planificado', 'migrado')),
    sessionId TEXT,
    fecha_creacion TEXT DEFAULT (datetime('now')),
    fecha_migracion TEXT,
    viaje_real_id INTEGER,
    FOREIGN KEY (viaje_real_id) REFERENCES viajes(id) ON DELETE SET NULL
  )
`, (err) => {
  if (err) {
    console.error('❌ Error al crear tabla viajes_futuros:', err.message);
  } else {
    console.log('✅ Tabla viajes_futuros creada o ya existe');
  }
});

// Índices para viajes_futuros
db.run('CREATE INDEX IF NOT EXISTS idx_viajes_futuros_estado ON viajes_futuros(estado)', (err) => {
  if (err) console.error('❌ Error creando índice idx_viajes_futuros_estado:', err.message);
  else console.log('✅ Índice idx_viajes_futuros_estado creado');
});

db.run('CREATE INDEX IF NOT EXISTS idx_viajes_futuros_sessionId ON viajes_futuros(sessionId)', (err) => {
  if (err) console.error('❌ Error creando índice idx_viajes_futuros_sessionId:', err.message);
  else console.log('✅ Índice idx_viajes_futuros_sessionId creado');
});

db.run('CREATE INDEX IF NOT EXISTS idx_viajes_futuros_fechas ON viajes_futuros(fecha_inicio, fecha_fin)', (err) => {
  if (err) console.error('❌ Error creando índice idx_viajes_futuros_fechas:', err.message);
  else console.log('✅ Índice idx_viajes_futuros_fechas creado');
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 2. TABLA: itinerarios_futuros
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

db.run(`
  CREATE TABLE IF NOT EXISTS itinerarios_futuros (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    viajeFuturoId INTEGER NOT NULL,
    fechaInicio TEXT NOT NULL,
    fechaFin TEXT NOT NULL,
    duracionDias INTEGER NOT NULL,
    destinosPorDia TEXT NOT NULL,
    descripcionGeneral TEXT,
    horaInicio TEXT,
    horaFin TEXT,
    climaGeneral TEXT,
    tipoDeViaje TEXT CHECK(tipoDeViaje IN ('costa', 'naturaleza', 'rural', 'urbana', 'cultural', 'trabajo')),
    itinerario_real_id INTEGER,
    FOREIGN KEY (viajeFuturoId) REFERENCES viajes_futuros(id) ON DELETE CASCADE,
    FOREIGN KEY (itinerario_real_id) REFERENCES ItinerarioGeneral(id) ON DELETE SET NULL
  )
`, (err) => {
  if (err) {
    console.error('❌ Error al crear tabla itinerarios_futuros:', err.message);
  } else {
    console.log('✅ Tabla itinerarios_futuros creada o ya existe');
  }
});

// Índices para itinerarios_futuros
db.run('CREATE INDEX IF NOT EXISTS idx_itinerarios_futuros_viaje ON itinerarios_futuros(viajeFuturoId)', (err) => {
  if (err) console.error('❌ Error creando índice idx_itinerarios_futuros_viaje:', err.message);
  else console.log('✅ Índice idx_itinerarios_futuros_viaje creado');
});

db.run('CREATE INDEX IF NOT EXISTS idx_itinerarios_futuros_fechas ON itinerarios_futuros(fechaInicio, fechaFin)', (err) => {
  if (err) console.error('❌ Error creando índice idx_itinerarios_futuros_fechas:', err.message);
  else console.log('✅ Índice idx_itinerarios_futuros_fechas creado');
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 3. TABLA: actividades_futuras
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

db.run(`
  CREATE TABLE IF NOT EXISTS actividades_futuras (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    viajeFuturoId INTEGER NOT NULL,
    itinerarioFuturoId INTEGER NOT NULL,
    tipoActividadId INTEGER NOT NULL,
    actividadDisponibleId INTEGER,
    nombre TEXT,
    descripcion TEXT,
    horaInicio TEXT NOT NULL,
    horaFin TEXT NOT NULL,
    ubicacion_planeada TEXT,
    
    -- Campos de estadísticas (vacíos en planificación)
    distanciaKm DECIMAL DEFAULT 0,
    distanciaMetros INTEGER DEFAULT 0,
    duracionSegundos INTEGER DEFAULT 0,
    duracionFormateada TEXT,
    velocidadMediaKmh DECIMAL DEFAULT 0,
    velocidadMaximaKmh DECIMAL DEFAULT 0,
    velocidadMinimaKmh DECIMAL DEFAULT 0,
    calorias INTEGER DEFAULT 0,
    pasosEstimados INTEGER DEFAULT 0,
    puntosGPS INTEGER DEFAULT 0,
    perfilTransporte TEXT,
    rutaGpxCompleto TEXT,
    rutaMapaCompleto TEXT,
    rutaManifest TEXT,
    rutaEstadisticas TEXT,
    rutaVisualSession TEXT,
    
    fechaCreacion TEXT DEFAULT (datetime('now')),
    fechaActualizacion TEXT DEFAULT (datetime('now')),
    actividad_real_id INTEGER,
    
    FOREIGN KEY (viajeFuturoId) REFERENCES viajes_futuros(id) ON DELETE CASCADE,
    FOREIGN KEY (itinerarioFuturoId) REFERENCES itinerarios_futuros(id) ON DELETE CASCADE,
    FOREIGN KEY (tipoActividadId) REFERENCES TiposActividad(id),
    FOREIGN KEY (actividadDisponibleId) REFERENCES ActividadesDisponibles(id),
    FOREIGN KEY (actividad_real_id) REFERENCES actividades(id) ON DELETE SET NULL
  )
`, (err) => {
  if (err) {
    console.error('❌ Error al crear tabla actividades_futuras:', err.message);
  } else {
    console.log('✅ Tabla actividades_futuras creada o ya existe');
  }
});

// Índices para actividades_futuras
db.run('CREATE INDEX IF NOT EXISTS idx_actividades_futuras_viaje ON actividades_futuras(viajeFuturoId)', (err) => {
  if (err) console.error('❌ Error creando índice idx_actividades_futuras_viaje:', err.message);
  else console.log('✅ Índice idx_actividades_futuras_viaje creado');
});

db.run('CREATE INDEX IF NOT EXISTS idx_actividades_futuras_itinerario ON actividades_futuras(itinerarioFuturoId)', (err) => {
  if (err) console.error('❌ Error creando índice idx_actividades_futuras_itinerario:', err.message);
  else console.log('✅ Índice idx_actividades_futuras_itinerario creado');
});

db.run('CREATE INDEX IF NOT EXISTS idx_actividades_futuras_tipo ON actividades_futuras(tipoActividadId)', (err) => {
  if (err) console.error('❌ Error creando índice idx_actividades_futuras_tipo:', err.message);
  else console.log('✅ Índice idx_actividades_futuras_tipo creado');
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 4. TABLA: log_migraciones (para auditoría)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

db.run(`
  CREATE TABLE IF NOT EXISTS log_migraciones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    viaje_futuro_id INTEGER NOT NULL,
    viaje_real_id INTEGER NOT NULL,
    fecha_migracion TEXT DEFAULT (datetime('now')),
    itinerarios_migrados INTEGER DEFAULT 0,
    actividades_migradas INTEGER DEFAULT 0,
    errores TEXT,
    FOREIGN KEY (viaje_futuro_id) REFERENCES viajes_futuros(id),
    FOREIGN KEY (viaje_real_id) REFERENCES viajes(id)
  )
`, (err) => {
  if (err) {
    console.error('❌ Error al crear tabla log_migraciones:', err.message);
  } else {
    console.log('✅ Tabla log_migraciones creada o ya existe');
  }
});

// Índices para log_migraciones
db.run('CREATE INDEX IF NOT EXISTS idx_log_migraciones_viaje_futuro ON log_migraciones(viaje_futuro_id)', (err) => {
  if (err) console.error('❌ Error creando índice idx_log_migraciones_viaje_futuro:', err.message);
  else console.log('✅ Índice idx_log_migraciones_viaje_futuro creado');
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 5. TABLA: track_edits (para ediciones no destructivas de GPX)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

db.run(`
  CREATE TABLE IF NOT EXISTS track_edits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actividadId INTEGER NOT NULL,
    action TEXT NOT NULL,
    startAnchor_json TEXT NOT NULL,
    endAnchor_json TEXT NOT NULL,
    config_json TEXT,
    syntheticPoints_json TEXT,
    injectedGeometry_json TEXT,
    createdAt TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (actividadId) REFERENCES actividades(id) ON DELETE CASCADE
  )
`, (err) => {
  if (err) {
    console.error('❌ Error al crear tabla track_edits:', err.message);
  } else {
    console.log('✅ Tabla track_edits creada o ya existe');

    // Migración silenciosa por si se creó sin injectedGeometry_json
    db.run("ALTER TABLE track_edits ADD COLUMN injectedGeometry_json TEXT", (alterErr) => {
      // Ignoramos el error si ya existe
    });

    // VALIDACIÓN ESTRICTA DE ESQUEMA PARA FASE 1
    db.all("PRAGMA table_info(track_edits)", (err, columns) => {
      if (err) {
        console.error('❌ Error verificando esquema de track_edits:', err.message);
        return;
      }

      const expectedColumns = [
        'id', 'actividadId', 'action', 'startAnchor_json',
        'endAnchor_json', 'config_json', 'syntheticPoints_json', 'injectedGeometry_json', 'createdAt'
      ];

      const actualColumns = columns.map(c => c.name);
      const missingColumns = expectedColumns.filter(c => !actualColumns.includes(c));
      const extraColumns = actualColumns.filter(c => !expectedColumns.includes(c));

      if (missingColumns.length > 0 || extraColumns.length > 0) {
        console.error('❌ DESVIACIÓN DE ESQUEMA DETECTADA EN track_edits!');
        // Ignore injectedGeometry_json as extra column if it's missing just for now, or just log
        if (missingColumns.length > 0) {
          // If only injectedGeometry_json is missing, it's being added by the ALTER TABLE
          if (missingColumns.length === 1 && missingColumns[0] === 'injectedGeometry_json') {
            console.log('  - Columna injectedGeometry_json en proceso de migración automática.');
          } else {
            console.error('  - Columnas faltantes:', missingColumns.join(', '));
          }
        }
        if (extraColumns.length > 0) console.error('  - Columnas sobrantes:', extraColumns.join(', '));
      } else {
        console.log('✅ Esquema de track_edits verificado correctamente (Fase 1).');
      }
    });
  }
});

db.run('CREATE INDEX IF NOT EXISTS idx_log_migraciones_fecha ON log_migraciones(fecha_migracion)', (err) => {
  if (err) console.error('❌ Error creando índice idx_log_migraciones_fecha:', err.message);
  else console.log('✅ Índice idx_log_migraciones_fecha creado');
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 6. TABLA: segments (Fase 2.1.a — segmentos de track para append)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

db.run(`
  CREATE TABLE IF NOT EXISTS segments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actividadId INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'original',
    segmentOrder INTEGER NOT NULL DEFAULT 0,
    points_json TEXT NOT NULL,
    createdAt TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (actividadId) REFERENCES actividades(id) ON DELETE CASCADE
  )
`, (err) => {
  if (err) {
    console.error('❌ Error al crear tabla segments:', err.message);
  } else {
    console.log('✅ Tabla segments creada o ya existe');
    // Índice compuesto para consulta rápida por actividad + orden
    db.run('CREATE INDEX IF NOT EXISTS idx_segments_actividad_order ON segments(actividadId, segmentOrder)', (idxErr) => {
      if (idxErr) console.error('❌ Error creando índice idx_segments_actividad_order:', idxErr.message);
    });
  }
});

console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('✅ MÓDULO 1: Tablas de Viajes Futuros inicializadas');
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// FIN MÓDULO 1: TABLAS VIAJES FUTUROS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// MÓDULO 2: ENDPOINTS VIAJES FUTUROS (PLANIFICACIÓN CON IA)
// Fecha: 2026-01-31
// Insertar DESPUÉS de todos los endpoints existentes
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 1. LISTAR VIAJES FUTUROS
// GET /viajes-futuros?estado=planificado
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.get('/viajes-futuros', (req, res) => {
  const { estado } = req.query;

  let sql = 'SELECT * FROM viajes_futuros';
  let params = [];

  if (estado) {
    sql += ' WHERE estado = ?';
    params.push(estado);
  }

  sql += ' ORDER BY fecha_inicio DESC';

  db.all(sql, params, (err, rows) => {
    if (err) {
      console.error('❌ Error al listar viajes futuros:', err.message);
      return res.status(500).json({ error: 'Error al obtener viajes futuros' });
    }

    console.log(`✅ Listados ${rows.length} viajes futuros`);
    res.json(rows);
  });
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 2. OBTENER VIAJE FUTURO POR ID (con itinerarios y actividades anidados)
// GET /viajes-futuros/:id
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.get('/viajes-futuros/:id', async (req, res) => {
  const { id } = req.params;

  try {
    // 1. Obtener viaje
    const viaje = await dbQuery.get(
      `SELECT * FROM viajes_futuros WHERE id = ?`,
      [id]
    );

    if (!viaje) {
      return res.status(404).json({ error: 'Viaje no encontrado' });
    }

    // 2. Obtener itinerarios
    const itinerarios = await dbQuery.all(
      `SELECT * FROM itinerarios_futuros WHERE viajeFuturoId = ? ORDER BY fechaInicio`,
      [id]
    );

    // 3. Obtener actividades con el nombre del tipo
    const actividades = await dbQuery.all(
      `SELECT 
                a.*,
                t.nombre as tipoActividad
             FROM actividades_futuras a
             LEFT JOIN TiposActividad t ON t.id = a.tipoActividadId
             WHERE a.viajeFuturoId = ?
             ORDER BY a.horaInicio`,
      [id]
    );

    // 4. Calcular estadísticas
    const totalDias = itinerarios.reduce((sum, it) => sum + it.duracionDias, 0);
    const totalActividades = actividades.length;
    const actividadesPorDia = totalDias > 0 ? (totalActividades / totalDias).toFixed(1) : 0;

    console.log(`✅ Viaje futuro ${id} obtenido: ${totalActividades} actividades en ${totalDias} días`);

    res.json({
      viaje,
      itinerarios,
      actividades,
      estadisticas: {
        total_dias: totalDias,
        total_actividades: totalActividades,
        actividades_por_dia: parseFloat(actividadesPorDia)
      }
    });

  } catch (error) {
    console.error('❌ Error obteniendo viaje futuro:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 3. CREAR VIAJE FUTURO
// POST /viajes-futuros
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.post('/viajes-futuros', (req, res) => {
  const { nombre, destino, fecha_inicio, fecha_fin, imagen, audio, descripcion, sessionId } = req.body;

  if (!nombre || !fecha_inicio || !fecha_fin) {
    return res.status(400).json({ error: 'Faltan campos obligatorios: nombre, fecha_inicio, fecha_fin' });
  }

  const sql = `
    INSERT INTO viajes_futuros 
    (nombre, destino, fecha_inicio, fecha_fin, imagen, audio, descripcion, sessionId, estado) 
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'planificado')
  `;

  db.run(
    sql,
    [nombre, destino, fecha_inicio, fecha_fin, imagen, audio, descripcion, sessionId],
    function (err) {
      if (err) {
        console.error('❌ Error al crear viaje futuro:', err.message);
        return res.status(500).json({ error: 'Error al crear viaje futuro' });
      }

      const nuevoId = this.lastID;
      console.log(`✅ Viaje futuro creado: ${nombre} (ID: ${nuevoId})`);

      res.status(201).json({
        id: nuevoId,
        nombre,
        destino,
        fecha_inicio,
        fecha_fin,
        estado: 'planificado',
        sessionId
      });
    }
  );
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 4. ACTUALIZAR VIAJE FUTURO
// PUT /viajes-futuros/:id
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.put('/viajes-futuros/:id', (req, res) => {
  const { id } = req.params;
  const { nombre, destino, fecha_inicio, fecha_fin, imagen, audio, descripcion } = req.body;

  // Verificar que el viaje existe y no está migrado
  db.get('SELECT estado FROM viajes_futuros WHERE id = ?', [id], (err, viaje) => {
    if (err) {
      console.error('❌ Error al verificar viaje:', err.message);
      return res.status(500).json({ error: 'Error al verificar viaje' });
    }

    if (!viaje) {
      return res.status(404).json({ error: 'Viaje futuro no encontrado' });
    }

    if (viaje.estado === 'migrado') {
      return res.status(400).json({ error: 'No se puede editar un viaje ya migrado' });
    }

    const sql = `
      UPDATE viajes_futuros 
      SET nombre = ?, destino = ?, fecha_inicio = ?, fecha_fin = ?, imagen = ?, audio = ?, descripcion = ?
      WHERE id = ?
    `;

    db.run(
      sql,
      [nombre, destino, fecha_inicio, fecha_fin, imagen, audio, descripcion, id],
      function (err) {
        if (err) {
          console.error('❌ Error al actualizar viaje futuro:', err.message);
          return res.status(500).json({ error: 'Error al actualizar viaje futuro' });
        }

        console.log(`✅ Viaje futuro actualizado: ${nombre} (ID: ${id})`);
        res.json({ message: 'Viaje futuro actualizado correctamente', id });
      }
    );
  });
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 5. ELIMINAR VIAJE FUTURO
// DELETE /viajes-futuros/:id
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.delete('/viajes-futuros/:id', (req, res) => {
  const { id } = req.params;

  db.run('DELETE FROM viajes_futuros WHERE id = ?', [id], function (err) {
    if (err) {
      console.error('❌ Error al eliminar viaje futuro:', err.message);
      return res.status(500).json({ error: 'Error al eliminar viaje futuro' });
    }

    if (this.changes === 0) {
      return res.status(404).json({ error: 'Viaje futuro no encontrado' });
    }

    console.log(`✅ Viaje futuro eliminado (ID: ${id})`);
    res.json({ message: 'Viaje futuro eliminado correctamente', id });
  });
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 6. CREAR ITINERARIO PARA UN VIAJE FUTURO
// POST /viajes-futuros/:id/itinerarios
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.post('/viajes-futuros/:id/itinerarios', (req, res) => {
  const { id } = req.params;
  const { fechaInicio, fechaFin, duracionDias, destinosPorDia, descripcionGeneral, horaInicio, horaFin, climaGeneral, tipoDeViaje } = req.body;

  if (!fechaInicio || !fechaFin || !duracionDias || !destinosPorDia) {
    return res.status(400).json({ error: 'Faltan campos obligatorios' });
  }

  const sql = `
    INSERT INTO itinerarios_futuros 
    (viajeFuturoId, fechaInicio, fechaFin, duracionDias, destinosPorDia, descripcionGeneral, horaInicio, horaFin, climaGeneral, tipoDeViaje)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  db.run(
    sql,
    [id, fechaInicio, fechaFin, duracionDias, destinosPorDia, descripcionGeneral, horaInicio, horaFin, climaGeneral, tipoDeViaje],
    function (err) {
      if (err) {
        console.error('❌ Error al crear itinerario:', err.message);
        return res.status(500).json({ error: 'Error al crear itinerario' });
      }

      console.log(`✅ Itinerario creado (ID: ${this.lastID}) para viaje ${id}`);
      res.status(201).json({ id: this.lastID, viajeFuturoId: id });
    }
  );
});



// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 7. CREAR ACTIVIDAD PARA UN ITINERARIO FUTURO
// POST /itinerarios-futuros/:id/actividades
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.post('/itinerarios-futuros/:id/actividades', (req, res) => {
  const { id } = req.params;
  const { viajeFuturoId, tipoActividadId, actividadDisponibleId, nombre, descripcion, horaInicio, horaFin, ubicacion_planeada } = req.body;

  if (!viajeFuturoId || !tipoActividadId || !horaInicio || !horaFin) {
    return res.status(400).json({ error: 'Faltan campos obligatorios: viajeFuturoId, tipoActividadId, horaInicio, horaFin' });
  }

  const sql = `
    INSERT INTO actividades_futuras 
    (viajeFuturoId, itinerarioFuturoId, tipoActividadId, actividadDisponibleId, nombre, descripcion, horaInicio, horaFin, ubicacion_planeada)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  db.run(
    sql,
    [viajeFuturoId, id, tipoActividadId, actividadDisponibleId, nombre, descripcion, horaInicio, horaFin, ubicacion_planeada],
    function (err) {
      if (err) {
        console.error('❌ Error al crear actividad:', err.message);
        return res.status(500).json({ error: 'Error al crear actividad' });
      }

      console.log(`✅ Actividad creada (ID: ${this.lastID}) para itinerario ${id}`);
      res.status(201).json({ id: this.lastID, itinerarioFuturoId: id });
    }
  );
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 8. ACTUALIZAR ITINERARIO FUTURO
// PUT /itinerarios-futuros/:id
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.put('/itinerarios-futuros/:id', (req, res) => {
  const { id } = req.params;
  const { fechaInicio, fechaFin, duracionDias, destinosPorDia, descripcionGeneral, horaInicio, horaFin, climaGeneral, tipoDeViaje } = req.body;

  const sql = `
    UPDATE itinerarios_futuros 
    SET fechaInicio = ?, fechaFin = ?, duracionDias = ?, destinosPorDia = ?, descripcionGeneral = ?, horaInicio = ?, horaFin = ?, climaGeneral = ?, tipoDeViaje = ?
    WHERE id = ?
  `;

  db.run(
    sql,
    [fechaInicio, fechaFin, duracionDias, destinosPorDia, descripcionGeneral, horaInicio, horaFin, climaGeneral, tipoDeViaje, id],
    function (err) {
      if (err) {
        console.error('❌ Error al actualizar itinerario:', err.message);
        return res.status(500).json({ error: 'Error al actualizar itinerario' });
      }

      if (this.changes === 0) {
        return res.status(404).json({ error: 'Itinerario no encontrado' });
      }

      console.log(`✅ Itinerario actualizado (ID: ${id})`);
      res.json({ message: 'Itinerario actualizado correctamente', id });
    }
  );
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 9. ACTUALIZAR ACTIVIDAD FUTURA
// PUT /actividades-futuras/:id
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.put('/actividades-futuras/:id', (req, res) => {
  const { id } = req.params;
  const { tipoActividadId, actividadDisponibleId, nombre, descripcion, horaInicio, horaFin, ubicacion_planeada } = req.body;

  const sql = `
    UPDATE actividades_futuras 
    SET tipoActividadId = ?, actividadDisponibleId = ?, nombre = ?, descripcion = ?, horaInicio = ?, horaFin = ?, ubicacion_planeada = ?, fechaActualizacion = datetime('now')
    WHERE id = ?
  `;

  db.run(
    sql,
    [tipoActividadId, actividadDisponibleId, nombre, descripcion, horaInicio, horaFin, ubicacion_planeada, id],
    function (err) {
      if (err) {
        console.error('❌ Error al actualizar actividad:', err.message);
        return res.status(500).json({ error: 'Error al actualizar actividad' });
      }

      if (this.changes === 0) {
        return res.status(404).json({ error: 'Actividad no encontrada' });
      }

      console.log(`✅ Actividad actualizada (ID: ${id})`);
      res.json({ message: 'Actividad actualizada correctamente', id });
    }
  );
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 10. ELIMINAR ITINERARIO FUTURO
// DELETE /itinerarios-futuros/:id
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.delete('/itinerarios-futuros/:id', (req, res) => {
  const { id } = req.params;

  db.run('DELETE FROM itinerarios_futuros WHERE id = ?', [id], function (err) {
    if (err) {
      console.error('❌ Error al eliminar itinerario:', err.message);
      return res.status(500).json({ error: 'Error al eliminar itinerario' });
    }

    if (this.changes === 0) {
      return res.status(404).json({ error: 'Itinerario no encontrado' });
    }

    console.log(`✅ Itinerario eliminado (ID: ${id})`);
    res.json({ message: 'Itinerario eliminado correctamente', id });
  });
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 11. OBTENER ACTIVIDAD FUTURA INDIVIDUAL
// GET /actividades-futuras/:id
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.get('/actividades-futuras/:id', (req, res) => {
  const { id } = req.params;

  db.get('SELECT * FROM actividades_futuras WHERE id = ?', [id], (err, row) => {
    if (err) {
      console.error('❌ Error al obtener actividad:', err.message);
      return res.status(500).json({ error: 'Error al obtener actividad' });
    }

    if (!row) {
      return res.status(404).json({ error: 'Actividad no encontrada' });
    }

    res.json(row);
  });
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 12. ELIMINAR ACTIVIDAD FUTURA
// DELETE /actividades-futuras/:id
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.delete('/actividades-futuras/:id', (req, res) => {
  const { id } = req.params;

  db.run('DELETE FROM actividades_futuras WHERE id = ?', [id], function (err) {
    if (err) {
      console.error('❌ Error al eliminar actividad:', err.message);
      return res.status(500).json({ error: 'Error al eliminar actividad' });
    }

    if (this.changes === 0) {
      return res.status(404).json({ error: 'Actividad no encontrada' });
    }

    console.log(`✅ Actividad eliminada (ID: ${id})`);
    res.json({ message: 'Actividad eliminada correctamente', id });
  });
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 12. LISTAR ITINERARIOS DE UN VIAJE FUTURO
// GET /viajes-futuros/:id/itinerarios
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.get('/viajes-futuros/:id/itinerarios', (req, res) => {
  const { id } = req.params;

  db.all('SELECT * FROM itinerarios_futuros WHERE viajeFuturoId = ? ORDER BY fechaInicio', [id], (err, rows) => {
    if (err) {
      console.error('❌ Error al listar itinerarios:', err.message);
      return res.status(500).json({ error: 'Error al obtener itinerarios' });
    }

    console.log(`✅ Listados ${rows.length} itinerarios del viaje ${id}`);
    res.json(rows);
  });
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 13. LISTAR ACTIVIDADES DE UN ITINERARIO FUTURO
// GET /itinerarios-futuros/:id/actividades
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.get('/itinerarios-futuros/:id/actividades', (req, res) => {
  const { id } = req.params;

  db.all('SELECT * FROM actividades_futuras WHERE itinerarioFuturoId = ? ORDER BY horaInicio', [id], (err, rows) => {
    if (err) {
      console.error('❌ Error al listar actividades:', err.message);
      return res.status(500).json({ error: 'Error al obtener actividades' });
    }

    console.log(`✅ Listadas ${rows.length} actividades del itinerario ${id}`);
    res.json(rows);
  });
});


console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('✅ MÓDULO 2: Endpoints de Viajes Futuros inicializados');
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// FIN MÓDULO 2: ENDPOINTS VIAJES FUTUROS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ENDPOINT ESPECIAL: GUARDAR VIAJE DESDE PLAN DE IA
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.post('/viajes-futuros/desde-ia', async (req, res) => {
  const { plan } = req.body;

  if (!plan || !plan.viaje || !plan.itinerarios) {
    return res.status(400).json({ error: 'Plan incompleto' });
  }

  try {
    // 1. Crear el viaje
    const resultadoViaje = await dbQuery.run(
      `INSERT INTO viajes_futuros 
             (nombre, destino, fecha_inicio, fecha_fin, descripcion, estado, sessionId)
             VALUES (?, ?, ?, ?, ?, 'planificado', ?)`,
      [
        plan.viaje.nombre,
        plan.viaje.destino,
        plan.viaje.fecha_inicio,
        plan.viaje.fecha_fin,
        plan.viaje.descripcion || '',
        `ia-${Date.now()}`
      ]
    );

    const viajeId = resultadoViaje.lastID;
    console.log(`✅ Viaje creado con ID: ${viajeId}`);

    // 2. Preparar datos para un solo itinerario (resumen del viaje completo)
    const destinosPorDia = plan.itinerarios.map(it => {
      const numActividades = it.actividades?.length || 0;
      return `${it.fecha}: ${it.descripcion || 'Sin descripción'} (${numActividades} actividades)`;
    }).join(' | ');

    const duracionDias = plan.itinerarios.length;

    // 3. Crear UN itinerario general que engloba todo el viaje
    const resultadoItinerario = await dbQuery.run(
      `INSERT INTO itinerarios_futuros 
             (viajeFuturoId, fechaInicio, fechaFin, duracionDias, destinosPorDia, descripcionGeneral, tipoDeViaje)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        viajeId,
        plan.viaje.fecha_inicio,
        plan.viaje.fecha_fin,
        duracionDias,
        destinosPorDia,
        plan.viaje.descripcion || `Viaje planificado con IA - ${duracionDias} días`,
        plan.itinerarios[0]?.tipo_viaje || 'urbana'
      ]
    );

    const itinerarioId = resultadoItinerario.lastID;
    console.log(`✅ Itinerario general creado con ID: ${itinerarioId}`);

    // 4. Obtener ID del tipo de actividad por defecto (turismo)
    const tipoTurismo = await dbQuery.get(
      `SELECT id FROM TiposActividad WHERE nombre = 'Turismo' LIMIT 1`
    );
    const tipoTurismoId = tipoTurismo?.id || 1;

    // 5. Crear todas las actividades
    let actividadesCreadas = 0;

    for (const itinerarioDia of plan.itinerarios) {
      if (itinerarioDia.actividades && itinerarioDia.actividades.length > 0) {
        for (const act of itinerarioDia.actividades) {
          await dbQuery.run(
            `INSERT INTO actividades_futuras 
                         (viajeFuturoId, itinerarioFuturoId, tipoActividadId, nombre, descripcion, 
                          horaInicio, horaFin, ubicacion_planeada)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              viajeId,
              itinerarioId,
              tipoTurismoId,
              `${act.nombre} (${itinerarioDia.fecha})`,
              act.descripcion || '',
              act.hora_inicio,
              act.hora_fin,
              act.ubicacion || ''
            ]
          );

          actividadesCreadas++;
        }
      }
    }

    console.log(`✅ Plan guardado: 1 itinerario general, ${actividadesCreadas} actividades`);

    res.json({
      viaje_id: viajeId,
      itinerarios_creados: 1,
      actividades_creadas: actividadesCreadas,
      mensaje: `Viaje "${plan.viaje.nombre}" guardado correctamente`
    });

  } catch (error) {
    console.error('❌ Error guardando plan desde IA:', error.message);
    res.status(500).json({ error: error.message });
  }
});



// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// MÓDULO 6: ENDPOINTS IA - INTEGRACIÓN CON GEMINI 3.6 FLASH (GOOGLE AI STUDIO)
// Fecha: 2026-09-05
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━


app.post('/ia/chat', iaRateLimiter, verificarLimiteTokens, async (req, res) => {
  const { sessionId, mensaje, apiKey } = req.body;

  if (!sessionId || !mensaje) {
    return res.status(400).json({ error: 'Faltan campos obligatorios: sessionId, mensaje' });
  }

  const inicio = Date.now();

  try {
    // 1. Guardar mensaje del usuario en BD
    await dbQuery.run(
      `INSERT INTO conversaciones_ia (sessionId, rol, mensaje, timestamp) 
       VALUES (?, 'user', ?, datetime('now'))`,
      [sessionId, mensaje]
    );

    console.log(`📤 [IA] Usuario (${sessionId.substring(0, 8)}): ${mensaje.substring(0, 50)}...`);

    // 2. Obtener historial de la conversación (últimos 20 mensajes)
    const historial = await dbQuery.all(
      `SELECT rol, mensaje FROM conversaciones_ia 
       WHERE sessionId = ? 
       ORDER BY timestamp ASC 
       LIMIT 20`,
      [sessionId]
    );

    // 3. Llamar al nuevo motor Gemini 3.6 Flash
    const historialPrevio = historial.slice(0, -1);
    const respuestaGemini = await planificadorViajesIA.chat(historialPrevio, mensaje, apiKey);

    const respuestaIA = respuestaGemini.mensaje;
    const tokensUsados = respuestaGemini.tokens;
    const tiempoRespuesta = respuestaGemini.tiempo_ms;
    const planDetectado = respuestaGemini.plan_detectado;
    const datosEstructurados = respuestaGemini.datos_estructurados;

    console.log(`📥 [IA Gemini] Respuesta recibida (${tokensUsados} tokens, ${tiempoRespuesta}ms, planDetectado: ${planDetectado})`);

    // 4. Guardar respuesta de la IA en BD
    const resultadoInsert = await dbQuery.run(
      `INSERT INTO conversaciones_ia 
       (sessionId, rol, mensaje, timestamp, tokens_usados, tiempo_respuesta, datos_estructurados, modelo) 
       VALUES (?, 'assistant', ?, datetime('now'), ?, ?, ?, ?)`,
      [
        sessionId,
        respuestaIA,
        tokensUsados,
        tiempoRespuesta,
        datosEstructurados ? JSON.stringify(datosEstructurados) : null,
        respuestaGemini.modelo
      ]
    );

    // 5. Responder al frontend
    res.json({
      id: resultadoInsert.lastID,
      mensaje: respuestaIA,
      tokens: tokensUsados,
      tiempo_ms: tiempoRespuesta,
      plan_detectado: planDetectado,
      datos_estructurados: datosEstructurados,
      citations: [],
      // Información de cuota de sesión
      limite_tokens: {
        consumidos: (req.tokensConsumidos || 0) + tokensUsados,
        maximo: MAX_TOKENS_POR_SESION,
        restantes: Math.max(0, (req.tokensRestantes || MAX_TOKENS_POR_SESION) - tokensUsados),
        porcentaje_usado: Math.round(((req.tokensConsumidos || 0) + tokensUsados) / MAX_TOKENS_POR_SESION * 100)
      }
    });

  } catch (error) {
    console.error('❌ [IA Gemini] Error en chat:', error.message || error);

    res.status(error.status || 500).json({
      error: error.message || 'Error al procesar mensaje con Gemini',
      tiempo_ms: error.tiempo_ms || Date.now() - inicio
    });
  }
});



// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 2. VALIDAR API KEY
// POST /ia/validar-apikey
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.post('/ia/validar-apikey', async (req, res) => {
  const { apiKey } = req.body;

  if (!apiKey) {
    return res.status(400).json({ valida: false, error: 'API Key no proporcionada' });
  }

  try {
    console.log('🔑 Validando API Key de Gemini (Google AI Studio)...');
    const resultado = await planificadorViajesIA.validarApiKey(apiKey);
    res.json(resultado);
  } catch (error) {
    console.error('❌ [IA] Error validando API Key:', error.message);
    res.json({
      valida: false,
      error: error.message || 'No se pudo validar la API Key'
    });
  }
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 3. OBTENER HISTORIAL DE UNA SESIÓN
// GET /ia/historial/:sessionId
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.get('/ia/historial/:sessionId', async (req, res) => {
  const { sessionId } = req.params;

  try {
    const mensajes = await dbQuery.all(
      `SELECT 
        id, sessionId, rol, mensaje, timestamp, 
        tokens_usados, modelo, tiempo_respuesta, 
        datos_estructurados, tipo_interaccion 
       FROM conversaciones_ia 
       WHERE sessionId = ? 
       ORDER BY timestamp ASC`,
      [sessionId]
    );

    // Parsear datos_estructurados si existen
    const mensajesProcesados = mensajes.map(m => ({
      ...m,
      datos_estructurados: m.datos_estructurados ? JSON.parse(m.datos_estructurados) : null
    }));

    console.log(`📖 [IA] Historial cargado: ${mensajes.length} mensajes (${sessionId.substring(0, 8)})`);

    res.json({
      sessionId,
      total: mensajes.length,
      mensajes: mensajesProcesados
    });
  } catch (error) {
    console.error('❌ Error obteniendo historial:', error.message);
    res.status(500).json({ error: 'Error al obtener historial' });
  }
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 4. LIMPIAR HISTORIAL DE UNA SESIÓN
// DELETE /ia/historial/:sessionId
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.delete('/ia/historial/:sessionId', async (req, res) => {
  const { sessionId } = req.params;

  try {
    const resultado = await dbQuery.run(
      'DELETE FROM conversaciones_ia WHERE sessionId = ?',
      [sessionId]
    );

    console.log(`🗑️ [IA] Historial eliminado: ${resultado.changes} mensajes (${sessionId.substring(0, 8)})`);

    res.json({
      success: true,
      deleted: resultado.changes
    });
  } catch (error) {
    console.error('❌ Error eliminando historial:', error.message);
    res.status(500).json({ error: 'Error al eliminar historial' });
  }
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 5. LISTAR SESIONES ACTIVAS
// GET /ia/sesiones-activas
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.get('/ia/sesiones-activas', async (req, res) => {
  try {
    const sesiones = await dbQuery.all(
      `SELECT 
        sessionId,
        COUNT(*) as num_mensajes,
        MIN(timestamp) as inicio,
        MAX(timestamp) as ultimo_mensaje,
        SUM(CASE WHEN rol = 'user' THEN 1 ELSE 0 END) as mensajes_usuario,
        SUM(CASE WHEN rol = 'assistant' THEN 1 ELSE 0 END) as respuestas_ia,
        SUM(COALESCE(tokens_usados, 0)) as tokens_totales,
        SUM(CASE WHEN datos_estructurados IS NOT NULL THEN 1 ELSE 0 END) as tiene_plan
       FROM conversaciones_ia 
       GROUP BY sessionId 
       ORDER BY ultimo_mensaje DESC`,
      []
    );

    console.log(`📚 [IA] Sesiones activas: ${sesiones.length}`);
    res.json(sesiones);
  } catch (error) {
    console.error('❌ Error listando sesiones:', error.message);
    res.status(500).json({ error: 'Error al listar sesiones' });
  }
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 15. TRANSCRIBIR AUDIO (SPEECH-TO-TEXT)
// POST /archivos/:id/transcribir
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

app.post('/archivos/:id/transcribir', async (req, res) => {
  const { id } = req.params;
  const { force = false } = req.body;

  if (procesosTranscripcionActivos.has(id)) {
    return res.status(409).json({ error: 'Ya hay una transcripción en curso para este archivo' });
  }

  try {
    procesosTranscripcionActivos.add(id);

    // 1. Obtener información del archivo
    const archivo = await dbQuery.get("SELECT * FROM archivos WHERE id = ?", [id]);
    if (!archivo) {
      procesosTranscripcionActivos.delete(id);
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }

    // 2. Comprobar si ya tiene transcripción y no se fuerza
    if (archivo.transcripcion_raw && !force) {
      procesosTranscripcionActivos.delete(id);
      return res.json({
        text: archivo.transcripcion_raw,
        fromCache: true,
        message: 'Recuperado de la base de datos'
      });
    }

    // 3. Determinar qué archivo transcribir (principal o asociado)
    let rutaAudio = '';

    // Normalizar ruta (quitar uploads/ si existe)
    const limpiarRuta = (r) => r.replace(/^uploads[\\\/]/, '').replace(/\\/g, '/');

    if (archivo.tipo === 'audio' || archivo.tipo === 'video') {
      rutaAudio = path.join(uploadsPath, limpiarRuta(archivo.rutaArchivo));
    } else if (archivo.tipo === 'foto' || archivo.tipo === 'imagen') {
      const asociado = await dbQuery.get(
        "SELECT rutaArchivo FROM archivos_asociados WHERE archivoPrincipalId = ? AND tipo = 'audio' LIMIT 1",
        [id]
      );
      if (!asociado) {
        procesosTranscripcionActivos.delete(id);
        return res.status(400).json({ error: 'Este archivo no tiene audio asociado para transcribir' });
      }
      rutaAudio = path.join(uploadsPath, limpiarRuta(asociado.rutaArchivo));
    } else {
      procesosTranscripcionActivos.delete(id);
      return res.status(400).json({ error: 'El tipo de archivo no es válido para transcripción' });
    }

    if (!fs.existsSync(rutaAudio)) {
      console.error(`❌ Archivo no encontrado en: ${rutaAudio}`);
      procesosTranscripcionActivos.delete(id);
      return res.status(404).json({ error: 'El archivo de audio no existe físicamente en el servidor' });
    }

    // 4. Procesar audio (extraer de vídeo o comprimir si es necesario)
    let rutaProcesada = rutaAudio;
    let esTemporal = false;

    // Si es vídeo, extraer audio a MP3 temporal
    if (archivo.tipo === 'video') {
      const tmpPath = path.join(uploadsPath, `tmp_audio_${id}_${Date.now()}.mp3`);
      console.log(`🎬 [FFMPEG] Extrayendo audio de vídeo para ID ${id}...`);
      await new Promise((resolve, reject) => {
        exec(`${FFMPEG_BIN} -i "${rutaAudio}" -vn -acodec libmp3lame -y "${tmpPath}"`, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
      rutaProcesada = tmpPath;
      esTemporal = true;
    }

    // Comprobar tamaño (> 25MB) para Whisper
    const stats = fs.statSync(rutaProcesada);
    if (stats.size > 24 * 1024 * 1024) { // Dejamos margen (24MB)
      const compressedPath = path.join(uploadsPath, `comp_audio_${id}_${Date.now()}.mp3`);
      console.log(`📉 [FFMPEG] Comprimiendo audio para ID ${id} (${(stats.size / 1024 / 1024).toFixed(2)} MB)...`);
      await new Promise((resolve, reject) => {
        exec(`${FFMPEG_BIN} -i "${rutaProcesada}" -b:a 64k -y "${compressedPath}"`, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
      if (esTemporal) fs.unlinkSync(rutaProcesada);
      rutaProcesada = compressedPath;
      esTemporal = true;
    }

    // 5. Llamar a Motor Local (faster-whisper)
    console.log(`🎙️ [IA LOCAL] Transcribiendo con faster-whisper: ${path.basename(rutaProcesada)}...`);

    const scriptPath = path.join(__dirname, 'backend-services/stt-engine/transcribe_local.py');
    const model = "small";

    const transcription = await new Promise((resolve, reject) => {
      // Ejecutar script de python local
      // Asegurarse de que 'python' esté en el PATH y tenga las dependencias
      exec(`python "${scriptPath}" "${rutaProcesada}" --model ${model} --lang es`, (err, stdout, stderr) => {
        if (err) {
          console.error(`❌ Error en motor STT local: ${stderr}`);
          reject(new Error(stderr || err.message));
          return;
        }
        try {
          const result = JSON.parse(stdout);
          if (result.error) {
            reject(new Error(result.error));
          } else {
            resolve(result);
          }
        } catch (e) {
          reject(new Error(`Error de comunicación con el motor STT: ${stdout}`));
        }
      });
    });

    const text = transcription.text;

    // 6. Guardar en BD
    await dbQuery.run(
      "UPDATE archivos SET transcripcion_raw = ?, fechaActualizacion = datetime('now') WHERE id = ?",
      [text, id]
    );

    // 7. Limpiar archivos temporales
    if (esTemporal && fs.existsSync(rutaProcesada)) {
      fs.unlinkSync(rutaProcesada);
    }

    procesosTranscripcionActivos.delete(id);
    console.log(`✅ [IA] Transcripción completada para ID ${id}`);

    res.json({
      text,
      fromCache: false,
      message: 'Transcripción generada correctamente'
    });

  } catch (error) {
    procesosTranscripcionActivos.delete(id);
    console.error('❌ [IA] Error en transcripción:', error.message);
    res.status(500).json({ error: error.message || 'Error al transcribir el audio' });
  }
});


console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('✅ MÓDULO 6: Endpoints de IA inicializados');
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');


// Extraer fecha y hora de un archivo (EXIF o metadatos del sistema)


// Extraer fecha y hora de un archivo (EXIF o metadatos del sistema)
async function getFileMetadata(filePath, fileType) {
  try {
    // 1. Intenta leer EXIF (imágenes)
    if (['image/jpeg', 'image/png'].includes(fileType)) {
      const buffer = await readFileAsync(filePath);
      const parser = ExifParser.create(buffer);
      const result = parser.parse();

      if (result.tags?.DateTimeOriginal) {
        let fecha = '';
        let hora = '';
        const dt = result.tags.DateTimeOriginal;
        if (typeof dt === 'number') {
          const d = new Date(dt * 1000);
          fecha = d.toISOString().split('T')[0];
          hora = d.toTimeString().substring(0, 5);
        } else if (typeof dt === 'string') {
          // "YYYY:MM:DD HH:MM:SS"
          const dateStr = dt.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3').replace(' ', 'T');
          const d = new Date(dateStr);
          fecha = d.toISOString().split('T')[0];
          hora = d.toTimeString().substring(0, 5);
        } else if (dt instanceof Date) {
          fecha = dt.toISOString().split('T')[0];
          hora = dt.toTimeString().substring(0, 5);
        }
        return { fecha, hora };
      }
    }
    // 2. Fallback a metadatos del sistema
    const stats = fs.statSync(filePath);
    return {
      fecha: new Date(stats.mtime).toISOString().split('T')[0],
      hora: new Date(stats.mtime).toTimeString().substring(0, 5)
    };
  } catch (error) {
    console.error('Error leyendo metadatos:', error);
    return {
      fecha: new Date().toISOString().split('T')[0],
      hora: new Date().toTimeString().substring(0, 5)
    };
  }
}

/**
 * ✨ NUEVO: Genera una miniatura de un vídeo usando ffmpeg
 * Usa el ID del archivo para evitar colisiones.
 */
function generarMiniaturaVideo(archivoId, rutaCompleta, callback) {
  const thumbnailName = `thumb_${archivoId}.jpg`;
  const folder = path.dirname(rutaCompleta);
  const outputPath = path.join(folder, thumbnailName);

  console.log(`🎬 [FFMPEG] Generando miniatura para ID ${archivoId}...`);

  // Un fotograma del segundo 1; si el video es más corto, el primero
  const intentar = (segundo, siguiente) => {
    exec(`${FFMPEG_BIN} -ss ${segundo} -i "${rutaCompleta}" -vframes 1 -q:v 2 -y "${outputPath}"`, (error) => {
      if (!error && fs.existsSync(outputPath)) {
        // Ruta relativa a la carpeta uploads para guardar en DB
        return callback(path.relative(uploadsPath, outputPath).replace(/\\/g, '/'));
      }
      if (siguiente !== undefined) return intentar(siguiente);
      console.error(`❌ [FFMPEG] No se pudo generar miniatura para ID ${archivoId}`);
      callback(null);
    });
  };
  intentar(1, 0);
}

/** Crea, de una en una, las miniaturas de los videos que aún no la tienen. */
let generandoMiniaturas = false;
async function generarMiniaturasPendientes() {
  if (generandoMiniaturas) return { procesados: 0, total: 0 };
  generandoMiniaturas = true;
  let procesados = 0;
  try {
    const videos = await dbQuery.all(
      "SELECT id, rutaArchivo FROM archivos WHERE tipo = 'video' AND (urlPoster IS NULL OR urlPoster = '')", []
    );
    for (const v of videos) {
      const relativa = String(v.rutaArchivo || '').replace(/^uploads[\\\/]/, '');
      const rutaCompleta = path.join(uploadsPath, relativa);
      if (!relativa || !fs.existsSync(rutaCompleta)) continue;
      const miniatura = await new Promise((resolve) => generarMiniaturaVideo(v.id, rutaCompleta, resolve));
      if (miniatura) {
        await dbQuery.run('UPDATE archivos SET urlPoster = ? WHERE id = ?', [miniatura, v.id]);
        procesados++;
      }
    }
    if (videos.length) console.log(`🎞️ Miniaturas de vídeo creadas: ${procesados} de ${videos.length}`);
    return { procesados, total: videos.length };
  } catch (err) {
    console.error('❌ Error creando miniaturas pendientes:', err.message);
    return { procesados, total: 0 };
  } finally {
    generandoMiniaturas = false;
  }
}

/**
 * ✨ NUEVO: Transcodificar vídeo a formato H.264 (AVC) + AAC compatible con navegadores web
 */
function transcodificarVideoH264(rutaInput, callback) {
  const folder = path.dirname(rutaInput);
  const ext = path.extname(rutaInput);
  const base = path.basename(rutaInput, ext);
  const rutaTmp = path.join(folder, `${base}_h264_tmp${ext}`);

  console.log(`🎬 [FFMPEG] Transcodificando vídeo a H.264 para web: ${path.basename(rutaInput)}...`);
  const command = `${FFMPEG_BIN} -i "${rutaInput}" -c:v libx264 -preset fast -crf 23 -c:a aac -b:a 128k -movflags +faststart -y "${rutaTmp}"`;

  exec(command, (error, stdout, stderr) => {
    if (error) {
      console.error(`❌ [FFMPEG] Error transcodificando vídeo:`, error.message);
      if (fs.existsSync(rutaTmp)) {
        try { fs.unlinkSync(rutaTmp); } catch (e) {}
      }
      return callback(error);
    }

    try {
      fs.copyFileSync(rutaTmp, rutaInput);
      fs.unlinkSync(rutaTmp);
      console.log(`✅ [FFMPEG] Vídeo transcodificado con éxito a H.264: ${path.basename(rutaInput)}`);
      callback(null);
    } catch (errCopy) {
      console.error(`❌ [FFMPEG] Error reemplazando vídeo original:`, errCopy.message);
      callback(errCopy);
    }
  });
}

/**
 * ✨ NUEVO: Endpoint para transcodificar a H.264 cualquier vídeo de un archivo
 */
app.post('/archivos/:id/transcodificar-h264', (req, res) => {
  const { id } = req.params;
  db.get('SELECT * FROM archivos WHERE id = ?', [id], (err, archivo) => {
    if (err || !archivo) {
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }
    const rutaCompleta = path.join(uploadsPath, path.basename(archivo.ruta || archivo.url));
    if (!fs.existsSync(rutaCompleta)) {
      return res.status(404).json({ error: 'Fichero físico no encontrado' });
    }
    transcodificarVideoH264(rutaCompleta, (errTrans) => {
      if (errTrans) {
        return res.status(500).json({ error: 'Error al transcodificar vídeo: ' + errTrans.message });
      }
      res.json({ ok: true, mensaje: 'Vídeo transcodificado a H.264 correctamente' });
    });
  });
});

/**
 * ✨ NUEVO: Endpoint para recibir miniaturas generadas por el cliente
 * Permite persistir miniaturas sin depender de ffmpeg en el servidor.
 */
app.post('/archivos/:id/poster-cliente', bodyParser.json({ limit: '2mb' }), async (req, res) => {
  const { id } = req.params;
  const { imageBase64 } = req.body;

  if (!imageBase64) {
    return res.status(400).json({ error: 'Falta la imagen en base64' });
  }

  try {
    // 1. Obtener información del archivo para saber dónde guardarlo
    const archivo = await dbQuery.get("SELECT rutaArchivo FROM archivos WHERE id = ?", [id]);
    if (!archivo) return res.status(404).json({ error: 'Archivo no encontrado' });

    // 2. Preparar ruta
    const videoFolder = path.dirname(path.join(uploadsPath, archivo.rutaArchivo));
    const thumbnailName = `thumb_${id}.jpg`;
    const outputPath = path.join(videoFolder, thumbnailName);

    // 3. Guardar imagen
    const base64Data = imageBase64.replace(/^data:image\/jpeg;base64,/, "");
    fs.writeFileSync(outputPath, base64Data, 'base64');

    // 4. Actualizar base de datos
    const relativePath = path.relative(uploadsPath, outputPath).replace(/\\/g, '/');
    await dbQuery.run("UPDATE archivos SET urlPoster = ? WHERE id = ?", [relativePath, id]);

    console.log(`📸 [Poster-Cliente] Miniatura persistida para ID ${id}: ${relativePath}`);
    res.json({ success: true, urlPoster: relativePath });

  } catch (error) {
    console.error(`❌ [Poster-Cliente] Error:`, error.message);
    res.status(500).json({ error: error.message });
  }
});

// ========================================
// ENDPOINT: Información del servidor (para detección automática de IP)
// ========================================
app.get('/api/server-info', (req, res) => {
  const os = require('os');
  const interfaces = os.networkInterfaces();

  // Buscar la primera IP de red local
  let serverIP = 'localhost';

  for (const name in interfaces) {
    for (const iface of interfaces[name]) {
      // Buscar IPv4 no loopback
      if (iface.family === 'IPv4' && !iface.internal) {
        serverIP = iface.address;
        break;
      }
    }
    if (serverIP !== 'localhost') break;
  }

  console.log('📡 [Server Info] IP detectada:', serverIP);

  res.json({
    ip: serverIP,
    hostname: os.hostname(),
    timestamp: new Date().toISOString()
  });
});

// ----------------------------------------
// RUTAS PARA Viajes previstos
// ----------------------------------------

/**
 * 📊 Actualiza de forma acumulativa y canónica las estadísticas totales de un viaje
 * (total de kilómetros, tiempo empleado acumulado, pasos estimados, rango de fechas y número de días).
 * Si la descripción del viaje es del tipo auto-generado por importación ("Tracking importado..."),
 * se sincroniza para reflejar la totalidad de días, distancia, tiempo y pasos de todas las actividades.
 */
function actualizarEstadisticasTotalesViaje(viajeId) {
  if (!viajeId) return Promise.resolve(null);
  const vId = parseInt(viajeId, 10);
  if (isNaN(vId) || vId <= 0) return Promise.resolve(null);

  return new Promise((resolve) => {
    db.get('SELECT * FROM viajes WHERE id = ?', [vId], (err, viaje) => {
      if (err || !viaje) return resolve(null);

      db.get(`
        SELECT 
          COALESCE(SUM(distanciaKm), 0) as totalKm,
          COALESCE(SUM(duracionSegundos), 0) as totalSegundos,
          COALESCE(SUM(pasosEstimados), 0) as totalPasos,
          COUNT(id) as totalActividades
        FROM actividades 
        WHERE viajePrevistoId = ?
      `, [vId], (errAct, stats) => {
        if (errAct) return resolve(null);

        db.all(`
          SELECT fechaInicio, fechaFin 
          FROM ItinerarioGeneral 
          WHERE viajePrevistoId = ? 
          ORDER BY fechaInicio ASC
        `, [vId], (errItin, itins) => {
          const fechas = [];
          if (itins && itins.length > 0) {
            itins.forEach(it => {
              if (it.fechaInicio) fechas.push(it.fechaInicio);
              if (it.fechaFin) fechas.push(it.fechaFin);
            });
          }
          if (viaje.fecha_inicio) fechas.push(viaje.fecha_inicio);
          if (viaje.fecha_fin) fechas.push(viaje.fecha_fin);

          fechas.sort();
          const minFecha = fechas.length > 0 ? fechas[0] : viaje.fecha_inicio;
          const maxFecha = fechas.length > 0 ? fechas[fechas.length - 1] : (viaje.fecha_fin || minFecha);

          let totalDias = (itins && itins.length > 0) ? itins.length : 1;
          if (minFecha && maxFecha) {
            const d1 = new Date(minFecha);
            const d2 = new Date(maxFecha);
            const diffDays = Math.round(Math.abs(d2 - d1) / (1000 * 60 * 60 * 24)) + 1;
            if (!isNaN(diffDays) && diffDays > 0) {
              totalDias = Math.max(totalDias, diffDays);
            }
          }

          const totalKm = stats ? Number(stats.totalKm || 0) : 0;
          const totalSegundos = stats ? Number(stats.totalSegundos || 0) : 0;
          const totalPasos = stats ? Number(stats.totalPasos || 0) : 0;

          const horas = Math.floor(totalSegundos / 3600);
          const minutos = Math.floor((totalSegundos % 3600) / 60);
          const segundos = totalSegundos % 60;
          const duracionFormateada = `${String(horas).padStart(2, '0')}:${String(minutos).padStart(2, '0')}:${String(segundos).padStart(2, '0')}`;
          const duracionCorta = `${horas}h ${String(minutos).padStart(2, '0')}m`;

          const diasTexto = `${totalDias} ${totalDias === 1 ? 'día' : 'días'}`;
          const pasosTexto = totalPasos > 0 ? ` - ${totalPasos.toLocaleString('es-ES')} pasos` : '';

          let nuevaDescripcion = viaje.descripcion;
          const esDescTracking = !viaje.descripcion || 
            viaje.descripcion.startsWith('Tracking importado') || 
            viaje.descripcion.includes('Tracking importado desde AudioPhotoApp');

          if (esDescTracking && totalKm > 0) {
            nuevaDescripcion = `Tracking importado desde AudioPhotoApp - ${diasTexto} - ${totalKm.toFixed(2)} km - ${duracionFormateada} (${duracionCorta})${pasosTexto}`;
          }

          db.run(`
            UPDATE viajes 
            SET fecha_inicio = ?, fecha_fin = ?, descripcion = ? 
            WHERE id = ?
          `, [minFecha, maxFecha, nuevaDescripcion, vId], (errUpd) => {
            if (errUpd) console.warn('⚠️ Error al actualizar totales del viaje:', errUpd.message);
            else console.log(`✅ [ESTADÍSTICAS TOTALES] Viaje ${vId} sincronizado: ${minFecha} a ${maxFecha} | ${totalKm.toFixed(2)} km | ${duracionFormateada} | ${totalPasos} pasos | ${totalDias} días`);

            resolve({
              viajeId: vId,
              minFecha,
              maxFecha,
              totalDias,
              totalKm,
              totalSegundos,
              duracionFormateada,
              duracionCorta,
              totalPasos,
              descripcion: nuevaDescripcion
            });
          });
        });
      });
    });
  });
}

/**
 * 📊 Recalcula la distancia total y desglose de transporte de una actividad con segmentos
 * asegurando que todos los medios (terrestre, barco, avión, etc.) sumen al total canónico.
 */
async function recalcularEstadisticasActividad(actividadId) {
  if (!actividadId) return null;
  const actId = parseInt(actividadId, 10);
  if (isNaN(actId) || actId <= 0) return null;

  try {
    const actRow = await dbQuery.get('SELECT id, viajePrevistoId, distanciaKm, perfilTransporte FROM actividades WHERE id = ?', [actId]);
    if (!actRow) return null;

    const segRows = await dbQuery.all('SELECT * FROM segments WHERE actividadId = ? ORDER BY segmentOrder ASC', [actId]);
    if (!segRows || segRows.length === 0) return null;

    function calcDistM(lat1, lon1, lat2, lon2) {
      const R = 6371e3;
      const phi1 = (lat1 * Math.PI) / 180;
      const phi2 = (lat2 * Math.PI) / 180;
      const dphi = ((lat2 - lat1) * Math.PI) / 180;
      const dlam = ((lon2 - lon1) * Math.PI) / 180;
      const a = Math.sin(dphi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlam / 2) ** 2;
      return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function resolveAnchorIdx(anchor, ptsList) {
      if (!ptsList || ptsList.length === 0) return -1;
      if (anchor && anchor.time) {
        const aTime = new Date(anchor.time).getTime();
        let bestIdx = -1, minDiff = Infinity;
        for (let i = 0; i < ptsList.length; i++) {
          if (ptsList[i].time) {
            const diff = Math.abs(new Date(ptsList[i].time).getTime() - aTime);
            if (diff < minDiff) { minDiff = diff; bestIdx = i; }
          }
        }
        if (bestIdx !== -1 && minDiff < 2000) return bestIdx;
      }
      let bestIdx = -1, minD = Infinity;
      for (let i = 0; i < ptsList.length; i++) {
        const d = Math.abs(ptsList[i].lat - anchor.lat) + Math.abs(ptsList[i].lng - anchor.lng);
        if (d < minD) { minD = d; bestIdx = i; }
      }
      return minD < 0.0002 ? bestIdx : -1;
    }

    let replayed = [];
    for (const seg of segRows) {
      let pts = [];
      try { pts = JSON.parse(seg.points_json || '[]'); } catch (e) {}
      if (!pts || pts.length === 0) continue;
      if (seg.source === 'original' || seg.source === 'user-append') {
        replayed.push(...pts);
      } else if (seg.source === 'user-prepend') {
        replayed.unshift(...pts);
      } else if (seg.source === 'user-override' || seg.source === 'user-insert') {
        const idxA = resolveAnchorIdx(pts[0], replayed);
        const idxB = resolveAnchorIdx(pts[pts.length - 1], replayed);
        if (idxA !== -1 && idxB !== -1) {
          replayed.splice(Math.min(idxA, idxB), Math.abs(idxB - idxA) + 1, ...pts);
        }
      } else if (seg.source === 'user-delete') {
        const idxA = resolveAnchorIdx(pts[0], replayed);
        const idxB = resolveAnchorIdx(pts[1] || pts[pts.length - 1], replayed);
        if (idxA !== -1 && idxB !== -1) {
          replayed.splice(Math.min(idxA, idxB), Math.abs(idxB - idxA) + 1);
        }
      }
    }

    if (replayed.length === 0) return null;

    let totalDistM = 0;
    const distPorModo = {};
    let curMode = replayed[0]?.mode || 'walking';
    distPorModo[curMode] = 0;

    for (let i = 1; i < replayed.length; i++) {
      const d = calcDistM(replayed[i - 1].lat, replayed[i - 1].lng, replayed[i].lat, replayed[i].lng);
      totalDistM += d;
      const pMode = replayed[i].mode || curMode;
      distPorModo[pMode] = (distPorModo[pMode] || 0) + d;
      curMode = pMode;
    }

    const totalKm = parseFloat((totalDistM / 1000).toFixed(2));
    const totalMetros = Math.round(totalDistM);

    let dominantMode = 'walking';
    let maxDistMode = 0;
    for (const [mode, distM] of Object.entries(distPorModo)) {
      if (distM > maxDistMode) {
        maxDistMode = distM;
        dominantMode = mode;
      }
    }

    let nuevaDescripcion = actRow.descripcion;
    if (nuevaDescripcion && typeof nuevaDescripcion === 'string') {
      nuevaDescripcion = nuevaDescripcion.replace(/Distancia:\s*[\d\.]+\s*km/i, `Distancia: ${totalKm} km`);
    }

    await dbQuery.run(`
      UPDATE actividades 
      SET distanciaKm = ?, distanciaMetros = ?, puntosGPS = ?, perfilTransporte = ?, descripcion = ?
      WHERE id = ?
    `, [totalKm, totalMetros, replayed.length, dominantMode, nuevaDescripcion, actId]);

    console.log(`✅ [RECALC ACTIVIDAD] Actividad ${actId}: ${totalKm} km (${totalMetros} m), ${replayed.length} pts, perfil: ${dominantMode}`);

    if (actRow.viajePrevistoId) {
      await actualizarEstadisticasTotalesViaje(actRow.viajePrevistoId);
    }

    return { totalKm, totalMetros, puntosGPS: replayed.length, dominantMode };
  } catch (err) {
    console.error('❌ Error recalculando estadísticas de actividad:', err.message);
    return null;
  }
}

const MODE_META = {
  walking: { nombre: 'A pie', icono: 'fa-solid fa-person-walking', emoji: '🚶', esCaminar: true },
  walk: { nombre: 'A pie', icono: 'fa-solid fa-person-walking', emoji: '🚶', esCaminar: true },
  running: { nombre: 'Corriendo', icono: 'fa-solid fa-person-running', emoji: '🏃', esCaminar: true },
  senderismo: { nombre: 'Senderismo', icono: 'fa-solid fa-person-hiking', emoji: '🥾', esCaminar: true },
  driving: { nombre: 'Coche', icono: 'fa-solid fa-car', emoji: '🚗', esCaminar: false },
  car: { nombre: 'Coche', icono: 'fa-solid fa-car', emoji: '🚗', esCaminar: false },
  boat: { nombre: 'Barco', icono: 'fa-solid fa-ship', emoji: '🚢', esCaminar: false },
  ship: { nombre: 'Barco', icono: 'fa-solid fa-ship', emoji: '🚢', esCaminar: false },
  bus: { nombre: 'Autobús', icono: 'fa-solid fa-bus', emoji: '🚌', esCaminar: false },
  train: { nombre: 'Tren', icono: 'fa-solid fa-train', emoji: '🚆', esCaminar: false },
  plane: { nombre: 'Avión', icono: 'fa-solid fa-plane', emoji: '✈️', esCaminar: false },
  flight: { nombre: 'Avión', icono: 'fa-solid fa-plane', emoji: '✈️', esCaminar: false },
  cycling: { nombre: 'Bicicleta', icono: 'fa-solid fa-bicycle', emoji: '🚲', esCaminar: false },
  bike: { nombre: 'Bicicleta', icono: 'fa-solid fa-bicycle', emoji: '🚲', esCaminar: false }
};

function normalizarModoTransporte(rawMode, velocidadMedia) {
  if (!rawMode || rawMode === 'none' || rawMode === 'unknown') {
    if (velocidadMedia && velocidadMedia > 18) return 'driving';
    if (velocidadMedia && velocidadMedia > 0 && velocidadMedia <= 12) return 'walking';
    return 'walking';
  }
  const clean = String(rawMode).toLowerCase().trim();
  if (clean.includes('coche') || clean.includes('car') || clean.includes('driv') || clean.includes('auto')) return 'driving';
  if (clean.includes('barco') || clean.includes('boat') || clean.includes('ship') || clean.includes('ferry') || clean.includes('cruc')) return 'boat';
  if (clean.includes('bus') || clean.includes('autobus') || clean.includes('autobús')) return 'bus';
  if (clean.includes('tren') || clean.includes('train')) return 'train';
  if (clean.includes('avion') || clean.includes('avión') || clean.includes('plane') || clean.includes('flight')) return 'plane';
  if (clean.includes('bici') || clean.includes('bike') || clean.includes('cycl')) return 'cycling';
  if (clean.includes('run') || clean.includes('corr')) return 'running';
  if (clean.includes('walk') || clean.includes('camin') || clean.includes('send')) return 'walking';
  return clean;
}

/**
 * ⏱️ Extrae de forma robusta la duración en segundos de una actividad
 * revisando duracionSegundos, duracionFormateada, descripcion, horarios o velocidad.
 */
function obtenerSegundosActividad(act) {
  if (!act) return 0;
  if (act.duracionSegundos && act.duracionSegundos > 0) return act.duracionSegundos;
  if (act.duracionFormateada && typeof act.duracionFormateada === 'string') {
    const p = act.duracionFormateada.trim().split(':').map(Number);
    if (p.length === 3 && !p.some(isNaN)) {
      const s = p[0] * 3600 + p[1] * 60 + p[2];
      if (s > 0) return s;
    } else if (p.length === 2 && !p.some(isNaN)) {
      const s = p[0] * 60 + p[1];
      if (s > 0) return s;
    }
  }
  if (act.descripcion && typeof act.descripcion === 'string') {
    const m = act.descripcion.match(/Duraci[oó]n:\s*(\d{1,2}):(\d{2}):(\d{2})/i);
    if (m) return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10);
  }
  if (act.horaInicio && act.horaFin && act.horaInicio !== act.horaFin) {
    const pI = act.horaInicio.split(':').map(Number);
    const pF = act.horaFin.split(':').map(Number);
    if (pI.length >= 2 && pF.length >= 2 && !pI.some(isNaN) && !pF.some(isNaN)) {
      let diff = (pF[0] * 3600 + pF[1] * 60 + (pF[2] || 0)) - (pI[0] * 3600 + pI[1] * 60 + (pI[2] || 0));
      if (diff < 0) diff += 86400;
      if (diff > 0 && diff < 86400) return diff;
    }
  }
  if (act.distanciaKm && act.distanciaKm > 0 && act.velocidadMediaKmh && act.velocidadMediaKmh > 0) {
    return Math.round((act.distanciaKm / act.velocidadMediaKmh) * 3600);
  }
  return 0;
}

/**
 * 🕒 Normaliza marcas temporales de GPX de Mi Fitness / Reloj Xiaomi
 * Corrige el desfase si los puntos fueron grabados con hora local pero etiquetados con 'Z' (UTC).
 */
function normalizarTimestampsGpxRelojContenido(gpxContent, horaInicioActividad, fechaRecorridoReal) {
  if (!gpxContent || typeof gpxContent !== 'string') return gpxContent;
  try {
    const matchTrkptTime = gpxContent.match(/<trkpt[\s\S]*?<time>(.*?)<\/time>/);
    if (matchTrkptTime && matchTrkptTime[1] && horaInicioActividad) {
      const ptIso = matchTrkptTime[1];
      const mTime = ptIso.match(/T(\d{2}):(\d{2})/);
      const mAct = horaInicioActividad.match(/(\d{1,2}):(\d{2})/);
      if (mTime && mAct) {
        const ptHours = parseInt(mTime[1], 10);
        const ptMins = parseInt(mTime[2], 10);
        const actHours = parseInt(mAct[1], 10);
        const actMins = parseInt(mAct[2], 10);
        const ptTotal = ptHours * 60 + ptMins;
        const actTotal = actHours * 60 + actMins;
        if (Math.abs(ptTotal - actTotal) <= 15) {
          const testDt = fechaRecorridoReal ? new Date(fechaRecorridoReal + 'T12:00:00') : new Date();
          const tzOffsetHours = Math.round(-testDt.getTimezoneOffset() / 60);
          if (tzOffsetHours > 0) {
            const shiftMs = -tzOffsetHours * 3600 * 1000;
            let countFixed = 0;
            const fixedContent = gpxContent.replace(/(<trkpt[\s\S]*?<time>)([\d\-]+T[\d:]+(?:\.\d+)?Z?)(<\/time>)/g, (match, pre, tStr, suf) => {
              countFixed++;
              const dt = new Date(tStr);
              return pre + new Date(dt.getTime() + shiftMs).toISOString() + suf;
            });
            console.log(`🕒 [NORMALIZAR GPX RELOJ] Corregido desfase local->UTC de Mi Fitness: ${countFixed} puntos desplazados -${tzOffsetHours}h a UTC real`);
            return fixedContent;
          }
        }
      }
    }
  } catch (errNorm) {
    console.warn('⚠️ Error normalizando timestamps GPX reloj:', errNorm.message);
  }
  return gpxContent;
}

/**
 * 🔀 Fusión inteligente de GPX Híbrido: Reloj Xiaomi (Caminata de alta precisión) + Audio-Foto Dynamics (Tramos de Vehículo/Transporte)
 */
function fusionarGpxHibrido(mobileGpxContent, watchGpxContent, manifestData) {
  if (!mobileGpxContent || !watchGpxContent) {
    return null;
  }

  // 1. Extraer todos los puntos del reloj Xiaomi
  const watchPoints = [];
  const ptWatchRegex = /<trkpt\b([^>]*?)>([\s\S]*?)<\/trkpt>/gi;
  let matchW;
  while ((matchW = ptWatchRegex.exec(watchGpxContent)) !== null) {
    const attrs = matchW[1];
    const inner = matchW[2];
    const latM = attrs.match(/lat=["']([-0-9.]+)["']/i);
    const lonM = attrs.match(/lon=["']([-0-9.]+)["']/i);
    if (latM && lonM) {
      const lat = parseFloat(latM[1]);
      const lon = parseFloat(lonM[1]);
      const eleM = inner.match(/<ele>([\s\S]*?)<\/ele>/i);
      const timeM = inner.match(/<time>([\s\S]*?)<\/time>/i);
      if (timeM && timeM[1]) {
        const timeIso = timeM[1].trim();
        const timeMs = new Date(timeIso).getTime();
        if (!isNaN(timeMs)) {
          watchPoints.push({
            lat,
            lon,
            ele: eleM ? eleM[1].trim() : null,
            timeIso,
            timeMs
          });
        }
      }
    }
  }
  watchPoints.sort((a, b) => a.timeMs - b.timeMs);

  // 2. Extraer segmentos y puntos de Audio-Foto (Modo Dynamics)
  const segRegex = /<trkseg\b[^>]*>([\s\S]*?)<\/trkseg>/gi;
  const segments = [];
  let matchSeg;
  while ((matchSeg = segRegex.exec(mobileGpxContent)) !== null) {
    const segInner = matchSeg[1];
    const segProfileM = segInner.match(/<(?:profileId|transportMode|mode)>([\s\S]*?)<\/(?:profileId|transportMode|mode)>/i);
    const segProfile = segProfileM ? segProfileM[1].trim() : null;

    const pts = [];
    let matchP;
    const ptSegRegex = /<trkpt\b([^>]*?)>([\s\S]*?)<\/trkpt>/gi;
    while ((matchP = ptSegRegex.exec(segInner)) !== null) {
      const attrs = matchP[1];
      const pInner = matchP[2];
      const latM = attrs.match(/lat=["']([-0-9.]+)["']/i);
      const lonM = attrs.match(/lon=["']([-0-9.]+)["']/i);
      if (latM && lonM) {
        const lat = parseFloat(latM[1]);
        const lon = parseFloat(lonM[1]);
        const eleM = pInner.match(/<ele>([\s\S]*?)<\/ele>/i);
        const timeM = pInner.match(/<time>([\s\S]*?)<\/time>/i);
        const profM = pInner.match(/<(?:profileId|transportMode|mode)>([\s\S]*?)<\/(?:profileId|transportMode|mode)>/i);
        const pProfile = profM ? profM[1].trim() : (segProfile || 'walking');
        const timeIso = timeM ? timeM[1].trim() : null;
        const timeMs = timeIso ? new Date(timeIso).getTime() : 0;
        pts.push({
          lat,
          lon,
          ele: eleM ? eleM[1].trim() : null,
          timeIso,
          timeMs,
          profileId: pProfile
        });
      }
    }

    if (pts.length > 0) {
      let curSub = { profileId: pts[0].profileId, points: [] };
      for (const p of pts) {
        if (p.profileId.toLowerCase() !== curSub.profileId.toLowerCase()) {
          segments.push(curSub);
          curSub = { profileId: p.profileId, points: [] };
        }
        curSub.points.push(p);
      }
      segments.push(curSub);
    }
  }

  // Fallback si no tiene etiquetas trkseg
  if (segments.length === 0) {
    const pts = [];
    let matchP;
    const ptFlatRegex = /<trkpt\b([^>]*?)>([\s\S]*?)<\/trkpt>/gi;
    while ((matchP = ptFlatRegex.exec(mobileGpxContent)) !== null) {
      const attrs = matchP[1];
      const pInner = matchP[2];
      const latM = attrs.match(/lat=["']([-0-9.]+)["']/i);
      const lonM = attrs.match(/lon=["']([-0-9.]+)["']/i);
      if (latM && lonM) {
        const lat = parseFloat(latM[1]);
        const lon = parseFloat(lonM[1]);
        const eleM = pInner.match(/<ele>([\s\S]*?)<\/ele>/i);
        const timeM = pInner.match(/<time>([\s\S]*?)<\/time>/i);
        const profM = pInner.match(/<(?:profileId|transportMode|mode)>([\s\S]*?)<\/(?:profileId|transportMode|mode)>/i);
        const pProfile = profM ? profM[1].trim() : 'walking';
        const timeIso = timeM ? timeM[1].trim() : null;
        const timeMs = timeIso ? new Date(timeIso).getTime() : 0;
        pts.push({
          lat,
          lon,
          ele: eleM ? eleM[1].trim() : null,
          timeIso,
          timeMs,
          profileId: pProfile
        });
      }
    }
    if (pts.length > 0) {
      let curSub = { profileId: pts[0].profileId, points: [] };
      for (const p of pts) {
        if (p.profileId.toLowerCase() !== curSub.profileId.toLowerCase()) {
          segments.push(curSub);
          curSub = { profileId: p.profileId, points: [] };
        }
        curSub.points.push(p);
      }
      segments.push(curSub);
    }
  }

  const esPedestre = (profileId) => {
    const p = (profileId || '').toLowerCase().trim();
    return ['walking', 'caminar', 'running', 'correr', 'fitness', 'a pie', 'a_pie', 'pie', 'walk'].includes(p);
  };

  // 3. Fusión tramo a tramo
  const mergedSegments = [];
  let tramosVehiculo = 0;
  let tramosCaminata = 0;
  let ptsVehiculo = 0;
  let ptsCaminata = 0;

  for (const seg of segments) {
    const isPed = esPedestre(seg.profileId);
    const validTimes = seg.points.filter(p => p.timeMs > 0).map(p => p.timeMs);
    const startMs = validTimes.length > 0 ? Math.min(...validTimes) : 0;
    const endMs = validTimes.length > 0 ? Math.max(...validTimes) : 0;

    if (!isPed) {
      // VEHÍCULO / TRANSPORTE -> MANTENER AUDIO-FOTO AL 100%
      tramosVehiculo++;
      ptsVehiculo += seg.points.length;
      mergedSegments.push({
        profileId: seg.profileId,
        source: 'audio-photo-app',
        points: seg.points
      });
    } else {
      // CAMINATA A PIE -> PRIORIDAD AL RELOJ XIAOMI
      const matchingWatchPts = (watchPoints.length > 0 && startMs > 0 && endMs > 0)
        ? watchPoints.filter(wp => wp.timeMs >= (startMs - 25000) && wp.timeMs <= (endMs + 25000))
        : [];

      if (matchingWatchPts.length >= 3) {
        tramosCaminata++;
        ptsCaminata += matchingWatchPts.length;
        mergedSegments.push({
          profileId: seg.profileId || 'walking',
          source: 'reloj-xiaomi',
          points: matchingWatchPts.map(wp => ({
            lat: wp.lat,
            lon: wp.lon,
            ele: wp.ele,
            timeIso: wp.timeIso,
            timeMs: wp.timeMs,
            profileId: seg.profileId || 'walking'
          }))
        });
      } else {
        // Fallback a Audio-Foto si no hay suficientes puntos en el reloj
        tramosCaminata++;
        ptsCaminata += seg.points.length;
        mergedSegments.push({
          profileId: seg.profileId || 'walking',
          source: 'audio-photo-app-fallback',
          points: seg.points
        });
      }
    }
  }

  // 4. Construir XML del GPX Híbrido resultante
  const trackNombre = (manifestData?.nombre || 'Recorrido Híbrido').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let xml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="TravelMemoryApp_Hybrid_Xiaomi_Dynamics" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
  <metadata>
    <name>${trackNombre}</name>
    <time>${new Date().toISOString()}</time>
  </metadata>
  <trk>
    <name>${trackNombre}</name>
`;

  for (const mSeg of mergedSegments) {
    if (mSeg.points.length === 0) continue;
    xml += `    <trkseg>
      <extensions>
        <profileId>${mSeg.profileId}</profileId>
        <transportMode>${mSeg.profileId}</transportMode>
        <source>${mSeg.source}</source>
      </extensions>\n`;

    for (const pt of mSeg.points) {
      xml += `      <trkpt lat="${pt.lat}" lon="${pt.lon}">\n`;
      if (pt.ele !== null && pt.ele !== undefined) {
        xml += `        <ele>${pt.ele}</ele>\n`;
      }
      if (pt.timeIso) {
        xml += `        <time>${pt.timeIso}</time>\n`;
      }
      xml += `        <extensions>
          <profileId>${pt.profileId}</profileId>
          <transportMode>${pt.profileId}</transportMode>
          <mode>${pt.profileId}</mode>
          <routePhase>outbound</routePhase>
        </extensions>\n`;
      xml += `      </trkpt>\n`;
    }
    xml += `    </trkseg>\n`;
  }

  xml += `  </trk>
</gpx>`;

  const metricas = calcularMetricasDesdeGpxContenido(xml);

  return {
    gpxHibrido: xml,
    metricas,
    infoFusion: {
      tramosVehiculo,
      ptsVehiculo,
      tramosCaminata,
      ptsCaminata,
      totalPuntos: (metricas ? metricas.puntos : 0),
      totalKm: (metricas ? metricas.distanciaKm : 0)
    }
  };
}

/**
 * 📏 Extrae la distancia métrica real y duración precisa directamente de los puntos trkpt de un XML GPX
 */
function calcularMetricasDesdeGpxContenido(gpxContent) {
  if (!gpxContent || typeof gpxContent !== 'string') return null;
  const matches = [...gpxContent.matchAll(/lat=[\"']([-0-9.]+)[\"']\s+lon=[\"']([-0-9.]+)[\"']/g)];
  if (matches.length < 2) return null;
  let totalMetros = 0;
  function calcDist(lat1, lon1, lat2, lon2) {
    const R = 6371e3;
    const p1 = (lat1 * Math.PI) / 180;
    const p2 = (lat2 * Math.PI) / 180;
    const dp = ((lat2 - lat1) * Math.PI) / 180;
    const dl = ((lon2 - lon1) * Math.PI) / 180;
    const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  for (let i = 1; i < matches.length; i++) {
    totalMetros += calcDist(parseFloat(matches[i - 1][1]), parseFloat(matches[i - 1][2]), parseFloat(matches[i][1]), parseFloat(matches[i][2]));
  }
  const timeMatches = [...gpxContent.matchAll(/<time>([^<]+)<\/time>/g)].map(m => m[1]);
  let duracionSegundos = 0;
  if (timeMatches.length >= 2) {
    const tStart = new Date(timeMatches[0]).getTime();
    const tEnd = new Date(timeMatches[timeMatches.length - 1]).getTime();
    if (!isNaN(tStart) && !isNaN(tEnd) && tEnd > tStart) {
      duracionSegundos = Math.round((tEnd - tStart) / 1000);
    }
  }
  return {
    puntos: matches.length,
    distanciaMetros: Math.round(totalMetros),
    distanciaKm: parseFloat((totalMetros / 1000).toFixed(2)),
    duracionSegundos
  };
}

/**
 * 🚀 Calcula el desglose completo de kilómetros por medio de transporte (coche, barco, bus, a pie),
 * el desglose detallado por actividad individual, y extrae estrictamente las métricas activas a pie
 * a partir de un listado de actividades.
 */
async function calcularEstadisticasDesdeActividades(acts) {
  if (!acts || acts.length === 0) {
    return {
      totalKm: 0,
      desgloseTransporte: [],
      desgloseActividades: [],
      totalSegundosCaminando: 0,
      totalPasosCaminando: 0,
      totalKmCaminando: 0
    };
  }

  function calcDistM(lat1, lon1, lat2, lon2) {
    const R = 6371e3;
    const phi1 = (lat1 * Math.PI) / 180;
    const phi2 = (lat2 * Math.PI) / 180;
    const dphi = ((lat2 - lat1) * Math.PI) / 180;
    const dlam = ((lon2 - lon1) * Math.PI) / 180;
    const a = Math.sin(dphi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlam / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function resolveAnchorIdx(anchor, ptsList) {
    if (!ptsList || ptsList.length === 0) return -1;
    if (anchor && anchor.time) {
      const aTime = new Date(anchor.time).getTime();
      let bestIdx = -1, minDiff = Infinity;
      for (let i = 0; i < ptsList.length; i++) {
        if (ptsList[i].time) {
          const diff = Math.abs(new Date(ptsList[i].time).getTime() - aTime);
          if (diff < minDiff) { minDiff = diff; bestIdx = i; }
        }
      }
      if (bestIdx !== -1 && minDiff < 2000) return bestIdx;
    }
    let bestIdx = -1, minD = Infinity;
    for (let i = 0; i < ptsList.length; i++) {
      const d = Math.abs(ptsList[i].lat - anchor.lat) + Math.abs(ptsList[i].lng - anchor.lng);
      if (d < minD) { minD = d; bestIdx = i; }
    }
    return minD < 0.0002 ? bestIdx : -1;
  }

  const modosMetros = {};
  const modosSegundos = {};
  let totalKmSum = 0;
  let totalSegundosSum = 0;
  let segsCaminando = 0;
  let metrosCaminando = 0;
  let pasosCaminando = 0;

  for (const act of acts) {
    // 💡 Prioridad 1: Comprobar si la actividad tiene registro biométrico/reloj (travel_health_activity)
    let healthRow = null;
    try {
      healthRow = await dbQuery.get('SELECT distance_km, steps, duration_total, calories_active FROM travel_health_activity WHERE activity_id = ? ORDER BY id DESC LIMIT 1', [act.id]);
    } catch (eH) {}

    // Comprobar si la actividad tiene segmentos trazados/editados en la base de datos (cruceros, rutas segmentadas)
    const segRows = await dbQuery.all('SELECT * FROM segments WHERE actividadId = ? ORDER BY segmentOrder ASC', [act.id]);
    let replayed = [];
    if (segRows && segRows.length > 0) {
      for (const seg of segRows) {
        let pts = [];
        try { pts = JSON.parse(seg.points_json || '[]'); } catch (e) {}
        if (!pts || pts.length === 0) continue;
        if (seg.source === 'original' || seg.source === 'user-append') {
          replayed.push(...pts);
        } else if (seg.source === 'user-prepend') {
          replayed.unshift(...pts);
        } else if (seg.source === 'user-override' || seg.source === 'user-insert') {
          const idxA = resolveAnchorIdx(pts[0], replayed);
          const idxB = resolveAnchorIdx(pts[pts.length - 1], replayed);
          if (idxA !== -1 && idxB !== -1) {
            replayed.splice(Math.min(idxA, idxB), Math.abs(idxB - idxA) + 1, ...pts);
          }
        } else if (seg.source === 'user-delete') {
          const idxA = resolveAnchorIdx(pts[0], replayed);
          const idxB = resolveAnchorIdx(pts[1] || pts[pts.length - 1], replayed);
          if (idxA !== -1 && idxB !== -1) {
            replayed.splice(Math.min(idxA, idxB), Math.abs(idxB - idxA) + 1);
          }
        }
      }
    }

    let distKmAct = act.distanciaKm || 0;
    let distMAct = act.distanciaMetros || Math.round(distKmAct * 1000);
    let pasosAct = act.pasosEstimados || 0;
    const actSecs = obtenerSegundosActividad(act);
    let modoPredominanteAct = null;

    if (replayed.length > 1) {
      // 🌟 CASO CON SEGMENTOS: La ruta fue trazada o editada (ej. crucero en barco, traslados en coche/bus)
      let segDistM = 0;
      let curMode = normalizarModoTransporte(replayed[0]?.mode, act.velocidadMediaKmh);
      let actWalkDistM = 0;
      let actWalkSecs = 0;
      const modosActLocal = {};
      const modosSecsLocal = {};
      let totalSecsFromPoints = 0;

      for (let i = 1; i < replayed.length; i++) {
        const d = calcDistM(replayed[i - 1].lat, replayed[i - 1].lng, replayed[i].lat, replayed[i].lng);
        segDistM += d;
        let m = normalizarModoTransporte(replayed[i].mode, act.velocidadMediaKmh);
        if (!m || m === 'none') m = curMode;
        modosMetros[m] = (modosMetros[m] || 0) + d;
        modosActLocal[m] = (modosActLocal[m] || 0) + d;

        let dt = 0;
        if (replayed[i - 1].time && replayed[i].time) {
          dt = Math.max(0, (new Date(replayed[i].time).getTime() - new Date(replayed[i - 1].time).getTime()) / 1000);
        }
        modosSecsLocal[m] = (modosSecsLocal[m] || 0) + dt;
        totalSecsFromPoints += dt;

        const esWalk = MODE_META[m]?.esCaminar ?? (m === 'walking');
        if (esWalk) {
          actWalkDistM += d;
          actWalkSecs += dt;
        }
        curMode = m;
      }

      // Determinar el modo predominante de esta actividad concreta
      let maxMetersLocal = 0;
      for (const [mKey, mVal] of Object.entries(modosActLocal)) {
        if (mVal > maxMetersLocal) {
          maxMetersLocal = mVal;
          modoPredominanteAct = mKey;
        }
        let durModo = 0;
        if (totalSecsFromPoints > 0 && modosSecsLocal[mKey]) {
          durModo = modosSecsLocal[mKey];
        } else if (actSecs > 0 && segDistM > 0) {
          durModo = Math.round(actSecs * (mVal / segDistM));
        }
        modosSegundos[mKey] = (modosSegundos[mKey] || 0) + durModo;
      }

      distKmAct = parseFloat((segDistM / 1000).toFixed(2));
      distMAct = Math.round(segDistM);

      // Si hay registro biométrico del reloj Xiaomi para la parte a pie, respetarlo
      if (healthRow && healthRow.steps > 0) {
        pasosAct = healthRow.steps;
      } else if (act.pasosEstimados > 0) {
        pasosAct = act.pasosEstimados;
      } else {
        pasosAct = Math.round(actWalkDistM / 0.75);
      }

      // Sincronizar en base de datos para que la actividad refleje la distancia real de sus segmentos
      if (Math.abs((act.distanciaKm || 0) - distKmAct) > 0.05 || (modoPredominanteAct && act.perfilTransporte !== modoPredominanteAct)) {
        act.distanciaKm = distKmAct;
        act.distanciaMetros = distMAct;
        if (modoPredominanteAct) act.perfilTransporte = modoPredominanteAct;
        try {
          await dbQuery.run('UPDATE actividades SET distanciaKm = ?, distanciaMetros = ?, perfilTransporte = ? WHERE id = ?', [distKmAct, distMAct, act.perfilTransporte, act.id]);
        } catch (eUpdSeg) {}
      }

      metrosCaminando += actWalkDistM;
      segsCaminando += (actWalkSecs > 0 ? actWalkSecs : (modoPredominanteAct === 'walking' ? actSecs : 0));
      pasosCaminando += pasosAct;

    } else {
      // 🌟 CASO SIN SEGMENTOS: Aplicar reloj inteligente o fallback a app móvil
      // Si la actividad incluye transporte motorizado (coche, autobús, barco, tren, etc.),
      // el reloj Xiaomi no registra vehículos (solo pasos a pie).
      // Por tanto, solo aplicamos la distancia del reloj a actividades peatonales/caminar.
      const perfilNorm = (act.perfilTransporte || '').toLowerCase();
      const esTransporteMotorizado = ['car', 'driving', 'bus', 'train', 'boat', 'ferry', 'moto', 'flight'].includes(perfilNorm);

      if (healthRow && healthRow.distance_km > 0 && !esTransporteMotorizado) {
        // Prioridad 1: Reloj inteligente (para actividades a pie)
        distKmAct = Number(healthRow.distance_km);
        distMAct = Math.round(distKmAct * 1000);
        pasosAct = healthRow.steps || pasosAct;
        if (Math.abs((act.distanciaKm || 0) - distKmAct) > 0.05) {
          const origKm = act.distanciaGpsOriginal != null ? act.distanciaGpsOriginal : act.distanciaKm;
          const origPasos = act.pasosGpsOriginal != null ? act.pasosGpsOriginal : act.pasosEstimados;
          act.distanciaKm = distKmAct;
          act.distanciaMetros = distMAct;
          act.pasosEstimados = pasosAct;
          try {
            await dbQuery.run(
              `UPDATE actividades SET 
                distanciaKm = ?, 
                distanciaMetros = ?, 
                pasosEstimados = ?,
                distanciaGpsOriginal = COALESCE(distanciaGpsOriginal, ?),
                pasosGpsOriginal = COALESCE(pasosGpsOriginal, ?)
              WHERE id = ?`, 
              [distKmAct, distMAct, pasosAct, origKm, origPasos, act.id]
            );
          } catch (eUpd) {}
        }
      } else if (act.rutaEstadisticas) {
        // Prioridad 2: App Móvil (estadisticas.json) si se detecta que el GPX infló la distancia por deriva
        const statsPath = path.resolve(__dirname, 'uploads', act.rutaEstadisticas);
        const statsPathCwd = path.resolve(process.cwd(), 'uploads', act.rutaEstadisticas);
        const finalPath = fs.existsSync(statsPath) ? statsPath : (fs.existsSync(statsPathCwd) ? statsPathCwd : null);
        if (finalPath) {
          try {
            const raw = JSON.parse(fs.readFileSync(finalPath, 'utf8'));
            const rawAppKm = parseFloat(raw.distanciaKm || raw.distancia_km || raw.km || 0);
            if (rawAppKm > 0 && Math.abs((act.distanciaKm || 0) - rawAppKm) > 0.4) {
              distKmAct = rawAppKm;
              distMAct = parseInt(raw.distanciaMetros || raw.distancia_metros) || Math.round(rawAppKm * 1000);
              pasosAct = parseInt(raw.pasos || raw.pasos_estimados) || pasosAct;
              act.distanciaKm = distKmAct;
              act.distanciaMetros = distMAct;
              act.pasosEstimados = pasosAct;
              try {
                await dbQuery.run('UPDATE actividades SET distanciaKm = ?, distanciaMetros = ?, pasosEstimados = ? WHERE id = ?', [distKmAct, distMAct, pasosAct, act.id]);
              } catch (eUpd2) {}
            }
          } catch (eS) {}
        }
      }

      // Intentar obtener desglose de transporte rico desde estadisticas.json si tiene datos reales (> 50m)
      let desgloseFromStats = null;
      if (act.rutaEstadisticas) {
        const statsPath = path.resolve(__dirname, 'uploads', act.rutaEstadisticas);
        const statsPathCwd = path.resolve(process.cwd(), 'uploads', act.rutaEstadisticas);
        const finalPath = fs.existsSync(statsPath) ? statsPath : (fs.existsSync(statsPathCwd) ? statsPathCwd : null);
        if (finalPath) {
          try {
            const raw = JSON.parse(fs.readFileSync(finalPath, 'utf8'));
            const cand = (raw.desgloseTransporte && Array.isArray(raw.desgloseTransporte)) ? raw.desgloseTransporte : ((raw.desglose_transporte && Array.isArray(raw.desglose_transporte)) ? raw.desglose_transporte : null);
            if (cand && cand.length > 0) {
              const sumaM = cand.reduce((acc, c) => acc + (c.distanciaMetros || ((parseFloat(c.distanciaKm || c.km || 0)) * 1000) || 0), 0);
              if (sumaM > 50) desgloseFromStats = cand;
            }
          } catch (e) {}
        }
      }

      if (!desgloseFromStats && act.descripcion && act.descripcion.includes('Desglose transporte:')) {
        const lines = act.descripcion.split('\n');
        const parsedDesglose = [];
        let inDesglose = false;
        for (const line of lines) {
          if (line.includes('Desglose transporte:')) { inDesglose = true; continue; }
          if (inDesglose) {
            const mMatch = line.match(/-\s*([^:]+):\s*([\d\.]+)\s*km/i);
            if (mMatch) {
              const rawNombre = mMatch[1].trim();
              const dKm = parseFloat(mMatch[2]);
              const modoKey = normalizarModoTransporte(rawNombre);
              parsedDesglose.push({
                tipo: modoKey,
                nombre: rawNombre,
                distanciaMetros: Math.round(dKm * 1000),
                pasos: modoKey === 'walking' ? pasosAct : 0
              });
            }
          }
        }
        if (parsedDesglose.length > 0) {
          desgloseFromStats = parsedDesglose;
        }
      }

      if (desgloseFromStats && desgloseFromStats.length > 0) {
        for (const item of desgloseFromStats) {
          const itemMode = normalizarModoTransporte(item.tipo || item.id || item.nombre);
          let itemDistM = item.distanciaMetros || (parseFloat(item.distanciaKm || item.km || 0) * 1000) || 0;
          const itemSecs = item.duracionSegundos || item.duration || 0;
          let itemPasos = item.pasos || 0;

          if (healthRow && healthRow.distance_km > 0 && (itemMode === 'walking' || desgloseFromStats.length === 1)) {
            itemDistM = distMAct;
            itemPasos = pasosAct;
          }

          modosMetros[itemMode] = (modosMetros[itemMode] || 0) + itemDistM;
          modosSegundos[itemMode] = (modosSegundos[itemMode] || 0) + itemSecs;
          const esWalk = MODE_META[itemMode]?.esCaminar ?? (itemMode === 'walking');
          if (esWalk) {
            metrosCaminando += itemDistM;
            segsCaminando += itemSecs;
            if (itemPasos > 0) {
              pasosCaminando += itemPasos;
            } else if (itemDistM > 0) {
              pasosCaminando += Math.round(itemDistM / 0.75);
            }
          }
        }
        if (pasosCaminando === 0 && pasosAct > 0 && metrosCaminando > 0) {
          pasosCaminando = pasosAct;
        }
      } else {
        const m = normalizarModoTransporte(act.perfilTransporte, act.velocidadMediaKmh);
        modosMetros[m] = (modosMetros[m] || 0) + distMAct;
        modosSegundos[m] = (modosSegundos[m] || 0) + actSecs;

        const esWalk = MODE_META[m]?.esCaminar ?? (m === 'walking' || (!act.perfilTransporte && act.velocidadMediaKmh < 12));
        if (esWalk) {
          metrosCaminando += distMAct;
          segsCaminando += actSecs;
          const ratio = distMAct > 0 ? (pasosAct || 0) / (distMAct / 1000) : 0;
          if (pasosAct > 0 && ratio > 200 && ratio < 2500) {
            pasosCaminando += pasosAct;
          } else if (distMAct > 0) {
            pasosCaminando += Math.round(distMAct / 0.75);
          }
        }
      }
    }

    totalKmSum += distKmAct;
    totalSegundosSum += actSecs;

    // Metadatos calculados para desgloseActividades
    act._distKmCalculado = distKmAct;
    act._modoCalculado = modoPredominanteAct || normalizarModoTransporte(act.perfilTransporte, act.velocidadMediaKmh);
    act._pasosCalculado = pasosAct;
  }

  const desgloseList = [];
  const segsNoCaminando = Math.max(0, totalSegundosSum - segsCaminando);
  const metrosNoCaminando = Math.max(0, Object.entries(modosMetros).filter(([k]) => k !== 'walking').reduce((acc, [, m]) => acc + m, 0));

  for (const [modeKey, meters] of Object.entries(modosMetros)) {
    const km = parseFloat((meters / 1000).toFixed(2));
    if (km > 0.05) {
      const meta = MODE_META[modeKey] || {
        nombre: modeKey.charAt(0).toUpperCase() + modeKey.slice(1),
        icono: 'fa-solid fa-route',
        emoji: '🛣️'
      };
      const esWalk = (modeKey === 'walking' || meta.esCaminar);
      let durSecs = 0;
      if (esWalk) {
        durSecs = Math.round(segsCaminando > 0 ? segsCaminando : (modosSegundos[modeKey] || 0));
        if (durSecs === 0 && km > 0) durSecs = Math.round((km / 4.2) * 3600);
      } else {
        durSecs = Math.round(modosSegundos[modeKey] || 0);
        if (durSecs === 0 && segsNoCaminando > 0 && metrosNoCaminando > 0) {
          durSecs = Math.round(segsNoCaminando * (meters / metrosNoCaminando));
        } else if (durSecs === 0 && km > 0) {
          const velEstimada = modeKey === 'bus' ? 25 : (modeKey === 'driving' ? 50 : (modeKey === 'train' ? 70 : 20));
          durSecs = Math.round((km / velEstimada) * 3600);
        }
      }

      const h = Math.floor(durSecs / 3600);
      const m = Math.floor((durSecs % 3600) / 60);
      const s = durSecs % 60;
      const durTexto = h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
      const durFormateada = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;

      desgloseList.push({
        tipo: modeKey,
        nombre: meta.nombre,
        icono: meta.icono,
        emoji: meta.emoji,
        distanciaKm: km,
        distanciaMetros: Math.round(meters),
        duracionSegundos: durSecs,
        duracionTexto: durTexto,
        duracionFormateada: durFormateada,
        pasos: esWalk ? pasosCaminando : 0
      });
    }
  }
  desgloseList.sort((a, b) => b.distanciaKm - a.distanciaKm);

  // Generar desglose detallado por Actividad individual
  const desgloseActividades = acts.map((act, idx) => {
    const modo = act._modoCalculado || normalizarModoTransporte(act.perfilTransporte, act.velocidadMediaKmh);
    const meta = MODE_META[modo] || { nombre: 'A pie', emoji: '🚶', icono: 'fa-solid fa-person-walking' };
    const secs = obtenerSegundosActividad(act);
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    const durStr = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;

    let etiqueta = `Actividad ${idx + 1}`;
    if (act.nombre && !act.nombre.includes('Recorrido_Dynamics_')) {
      etiqueta = act.nombre;
    }

    const km = act._distKmCalculado !== undefined ? act._distKmCalculado : (act.distanciaKm !== undefined && act.distanciaKm !== null ? parseFloat(Number(act.distanciaKm).toFixed(2)) : (act.distanciaMetros ? parseFloat((act.distanciaMetros / 1000).toFixed(2)) : 0));
    const pasos = (act._pasosCalculado && act._pasosCalculado > 0) ? act._pasosCalculado : ((act.pasosEstimados && act.pasosEstimados > 0) ? act.pasosEstimados : Math.round((km * 1000) / 0.75));

    return {
      id: act.id,
      nombre: etiqueta,
      nombreCompleto: act.nombre || `Actividad ${act.id}`,
      distanciaKm: km,
      duracionSegundos: secs,
      duracionFormateada: durStr,
      perfilTransporte: modo,
      emoji: meta.emoji,
      nombreModo: meta.nombre,
      pasos: pasos
    };
  });

  const kmCaminando = parseFloat((metrosCaminando / 1000).toFixed(2));
  const finalTotalKm = parseFloat(totalKmSum.toFixed(2));

  // Determinar modo de transporte principal (por metros recorridos)
  let modoPrincipalKey = 'walking';
  let maxMetros = 0;
  for (const [mKey, mVal] of Object.entries(modosMetros)) {
    if (mVal > maxMetros) {
      maxMetros = mVal;
      modoPrincipalKey = mKey;
    }
  }
  const modoPrincipalMeta = MODE_META[modoPrincipalKey] || {
    nombre: modoPrincipalKey.charAt(0).toUpperCase() + modoPrincipalKey.slice(1),
    icono: 'fa-solid fa-person-walking',
    emoji: '🚶',
    esCaminar: true
  };

  return {
    totalKm: finalTotalKm,
    totalSegundos: Math.round(totalSegundosSum),
    modoPrincipal: {
      tipo: modoPrincipalKey,
      nombre: modoPrincipalMeta.nombre,
      icono: modoPrincipalMeta.icono,
      emoji: modoPrincipalMeta.emoji,
      esCaminar: modoPrincipalMeta.esCaminar
    },
    desgloseTransporte: desgloseList,
    desgloseActividades: desgloseActividades,
    totalSegundosCaminando: Math.round(segsCaminando),
    totalPasosCaminando: pasosCaminando,
    totalKmCaminando: kmCaminando
  };
}

/**
 * 🚀 Calcula el desglose completo de un viaje completo
 */
async function calcularEstadisticasCompletasViaje(viajeId) {
  if (!viajeId) return null;
  const vId = parseInt(viajeId, 10);
  if (isNaN(vId) || vId <= 0) return null;

  try {
    const acts = await dbQuery.all('SELECT * FROM actividades WHERE viajePrevistoId = ? ORDER BY id ASC', [vId]);
    return await calcularEstadisticasDesdeActividades(acts);
  } catch (err) {
    console.error(`❌ Error calculando estadísticas completas del viaje ${viajeId}:`, err.message);
    return null;
  }
}

/**
 * 🚀 Calcula el desglose completo de un itinerario específico
 */
async function calcularEstadisticasItinerario(itinerarioId) {
  if (!itinerarioId) return null;
  const iId = parseInt(itinerarioId, 10);
  if (isNaN(iId) || iId <= 0) return null;

  try {
    const acts = await dbQuery.all('SELECT * FROM actividades WHERE itinerarioId = ? ORDER BY id ASC', [iId]);
    return await calcularEstadisticasDesdeActividades(acts);
  } catch (err) {
    console.error(`❌ Error calculando estadísticas del itinerario ${itinerarioId}:`, err.message);
    return null;
  }
}

/**
 * 💾 Actualiza y persiste en la base de datos las estadísticas totales de un viaje
 */
async function actualizarEstadisticasTotalesViaje(viajeId) {
  if (!viajeId) return null;
  const stats = await calcularEstadisticasCompletasViaje(viajeId);
  if (!stats) return null;

  try {
    await dbQuery.run(`
      UPDATE viajes SET 
        desglose_transporte = ?,
        desglose_actividades = ?,
        total_segundos_caminando = ?,
        total_pasos_caminando = ?,
        total_km_caminando = ?
      WHERE id = ?
    `, [
      JSON.stringify(stats.desgloseTransporte),
      JSON.stringify(stats.desgloseActividades),
      stats.totalSegundosCaminando,
      stats.totalPasosCaminando,
      stats.totalKmCaminando,
      viajeId
    ]);

    // Corregir automáticamente el título o descripción del viaje si tenían el kilometraje inflado anterior
    try {
      const viajeRow = await dbQuery.get('SELECT nombre, descripcion FROM viajes WHERE id = ?', [viajeId]);
      if (viajeRow && stats.totalKm > 0) {
        let nuevoNombre = viajeRow.nombre;
        let nuevaDesc = viajeRow.descripcion;
        if (nuevoNombre && /-\s*[\d\.,]+\s*km/i.test(nuevoNombre)) {
          nuevoNombre = nuevoNombre.replace(/-\s*[\d\.,]+\s*km/i, `- ${stats.totalKm} km`);
        }
        if (nuevaDesc && /[\d\.,]+\s*km/i.test(nuevaDesc)) {
          nuevaDesc = nuevaDesc.replace(/[\d\.,]+\s*km/i, `${stats.totalKm} km`);
        }
        if (nuevoNombre !== viajeRow.nombre || nuevaDesc !== viajeRow.descripcion) {
          await dbQuery.run('UPDATE viajes SET nombre = ?, descripcion = ? WHERE id = ?', [nuevoNombre, nuevaDesc, viajeId]);
        }
      }
    } catch (eCorr) {}

    console.log(`✅ [STATS VIAJE] Viaje #${viajeId}: Total ${stats.totalKm} km (${stats.desgloseActividades.length} acts) | Caminando: ${stats.totalKmCaminando} km, ${stats.totalPasosCaminando} pasos, ${Math.floor(stats.totalSegundosCaminando/3600)}h ${Math.floor((stats.totalSegundosCaminando%3600)/60)}m`);
    return stats;
  } catch (err) {
    console.error(`❌ Error persistiendo estadísticas del viaje ${viajeId}:`, err.message);
    return null;
  }
}
global.actualizarEstadisticasTotalesViaje = actualizarEstadisticasTotalesViaje;

// Sincronizar automáticamente estadísticas de viajes y actividades importados en segundo plano
setTimeout(async () => {
  try {
    const actRows = await dbQuery.all(`SELECT DISTINCT actividadId FROM segments`);
    if (actRows && actRows.length > 0) {
      for (const a of actRows) {
        await recalcularEstadisticasActividad(a.actividadId);
      }
    }
  } catch (e) {
    console.warn('⚠️ Error sincronizando actividades con segmentos:', e.message);
  }

  db.all(`SELECT id FROM viajes`, async (err, rows) => {
    if (rows && rows.length > 0) {
      console.log(`🔄 [INICIO] Sincronizando estadísticas totales para ${rows.length} viajes...`);
      for (const r of rows) {
        try {
          await actualizarEstadisticasTotalesViaje(r.id);
        } catch (errViaje) {
          console.error(`Error actualizando stats viaje ${r.id}:`, errViaje.message);
        }
      }
    }
  });
}, 3000);

console.log('Registrando rutas de viajes...');

// Ruta para obtener todos los viajes
app.get('/viajes', (req, res) => {
  const sql = `
    SELECT 
      v.*,
      (SELECT CASE WHEN a.tipo = 'video' THEN a.urlPoster ELSE a.rutaArchivo END FROM archivos a 
       JOIN actividades act ON a.actividadId = act.id 
       WHERE (a.tipo IN ('foto','imagen') OR (a.tipo = 'video' AND IFNULL(a.urlPoster, '') <> '')) AND act.viajePrevistoId = v.id
       ORDER BY (a.tipo = 'video') ASC, RANDOM() LIMIT 1) AS foto_fallback,
      (SELECT COALESCE(SUM(act.distanciaKm), 0) FROM actividades act WHERE act.viajePrevistoId = v.id) AS total_km,
      (SELECT COALESCE(SUM(act.duracionSegundos), 0) FROM actividades act WHERE act.viajePrevistoId = v.id) AS total_segundos_raw,
      (SELECT COALESCE(SUM(act.pasosEstimados), 0) FROM actividades act WHERE act.viajePrevistoId = v.id) AS total_pasos_raw,
      (SELECT COUNT(it.id) FROM ItinerarioGeneral it WHERE it.viajePrevistoId = v.id) AS total_itinerarios
    FROM viajes v
  `;

  db.all(sql, [], (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }

    // Agregar URL completa para las imágenes y audios + Plan B foto aleatoria
    const viajesConImagenUrl = rows.map(viaje => {
      const fallbackUrl = viaje.foto_fallback ? `${req.protocol}://${req.get('host')}/uploads/${String(viaje.foto_fallback).replace(/^uploads[\\\/]/, '')}` : null;
      const imagenUrl = viaje.imagen ? `${req.protocol}://${req.get('host')}/uploads/${viaje.imagen}` : fallbackUrl;

      let desglose = [];
      try {
        if (typeof viaje.desglose_transporte === 'string') {
          desglose = JSON.parse(viaje.desglose_transporte || '[]');
        } else if (Array.isArray(viaje.desglose_transporte)) {
          desglose = viaje.desglose_transporte;
        }
      } catch (e) {
        desglose = [];
      }

      let desgloseActs = [];
      try {
        if (typeof viaje.desglose_actividades === 'string') {
          desgloseActs = JSON.parse(viaje.desglose_actividades || '[]');
        } else if (Array.isArray(viaje.desglose_actividades)) {
          desgloseActs = viaje.desglose_actividades;
        }
      } catch (e) {
        desgloseActs = [];
      }

      // Pasos caminando: dar prioridad absoluta a total_pasos_caminando
      const pasosCaminando = (viaje.total_pasos_caminando !== undefined && viaje.total_pasos_caminando !== null && viaje.total_pasos_caminando > 0)
        ? viaje.total_pasos_caminando
        : ((viaje.total_km_caminando !== undefined && viaje.total_km_caminando > 0)
            ? Math.round((viaje.total_km_caminando * 1000) / 0.75)
            : (viaje.total_km > 0 && desglose.length === 0 ? viaje.total_pasos_raw : 0));

      const segundosCaminando = (viaje.total_segundos_caminando !== undefined && viaje.total_segundos_caminando !== null && viaje.total_segundos_caminando > 0)
        ? viaje.total_segundos_caminando
        : 0;

      const modoPrincipal = (desglose && desglose.length > 0)
        ? {
            tipo: desglose[0].tipo,
            nombre: desglose[0].nombre,
            icono: desglose[0].icono,
            emoji: desglose[0].emoji,
            esCaminar: MODE_META[desglose[0].tipo]?.esCaminar ?? (desglose[0].tipo === 'walking')
          }
        : { tipo: 'walking', nombre: 'A pie', icono: 'fa-solid fa-person-walking', emoji: '🚶', esCaminar: true };

      const totalSegundos = (viaje.total_segundos_raw && viaje.total_segundos_raw > 0)
        ? viaje.total_segundos_raw
        : (viaje.total_segundos && viaje.total_segundos > 0 ? viaje.total_segundos : segundosCaminando);

      return {
        ...viaje,
        en_viaje_de: viaje.en_viaje_de || '🏖️ Vacaciones',
        imagen_url: imagenUrl,
        foto_fallback_url: fallbackUrl,
        audio_url: viaje.audio ? `${req.protocol}://${req.get('host')}/uploads/${viaje.audio}` : null,
        desglose_transporte: desglose,
        desglose_actividades: desgloseActs,
        modo_principal: modoPrincipal,
        total_pasos: pasosCaminando,
        total_segundos: totalSegundos,
        total_pasos_caminando: pasosCaminando,
        total_segundos_caminando: segundosCaminando,
        total_km_caminando: viaje.total_km_caminando || 0
      };
    });

    res.json(viajesConImagenUrl);
  });
});

// Ruta para obtener un viaje por id
app.get('/viajes/:id', async (req, res) => {
  const { id } = req.params;

  // Auto-sincronizar estadísticas si no las tiene o si es consultado
  try {
    await actualizarEstadisticasTotalesViaje(id);
  } catch (e) {
    console.warn('⚠️ Error al auto-sincronizar estadísticas en /viajes/:id:', e);
  }

  const sql = `
    SELECT 
      v.*,
      (SELECT CASE WHEN a.tipo = 'video' THEN a.urlPoster ELSE a.rutaArchivo END FROM archivos a 
       JOIN actividades act ON a.actividadId = act.id 
       WHERE (a.tipo IN ('foto','imagen') OR (a.tipo = 'video' AND IFNULL(a.urlPoster, '') <> '')) AND act.viajePrevistoId = v.id
       ORDER BY (a.tipo = 'video') ASC, RANDOM() LIMIT 1) AS foto_fallback,
      (SELECT COALESCE(SUM(act.distanciaKm), 0) FROM actividades act WHERE act.viajePrevistoId = v.id) AS total_km,
      (SELECT COALESCE(SUM(act.duracionSegundos), 0) FROM actividades act WHERE act.viajePrevistoId = v.id) AS total_segundos_raw,
      (SELECT COALESCE(SUM(act.pasosEstimados), 0) FROM actividades act WHERE act.viajePrevistoId = v.id) AS total_pasos_raw,
      (SELECT COUNT(it.id) FROM ItinerarioGeneral it WHERE it.viajePrevistoId = v.id) AS total_itinerarios
    FROM viajes v WHERE v.id = ?
  `;

  db.get(sql, [id], (err, row) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    if (!row) {
      res.status(404).json({ error: 'Viaje no encontrado' });
      return;
    }

    const fallbackUrl = row.foto_fallback ? `${req.protocol}://${req.get('host')}/uploads/${String(row.foto_fallback).replace(/^uploads[\\\/]/, '')}` : null;
    const imagenUrl = row.imagen ? `${req.protocol}://${req.get('host')}/uploads/${row.imagen}` : fallbackUrl;

    let desglose = [];
    try {
      if (typeof row.desglose_transporte === 'string') {
        desglose = JSON.parse(row.desglose_transporte || '[]');
      } else if (Array.isArray(row.desglose_transporte)) {
        desglose = row.desglose_transporte;
      }
    } catch (e) {
      desglose = [];
    }

    let desgloseActs = [];
    try {
      if (typeof row.desglose_actividades === 'string') {
        desgloseActs = JSON.parse(row.desglose_actividades || '[]');
      } else if (Array.isArray(row.desglose_actividades)) {
        desgloseActs = row.desglose_actividades;
      }
    } catch (e) {
      desgloseActs = [];
    }

    const pasosCaminando = (row.total_pasos_caminando !== undefined && row.total_pasos_caminando !== null && row.total_pasos_caminando > 0)
      ? row.total_pasos_caminando
      : ((row.total_km_caminando !== undefined && row.total_km_caminando > 0)
          ? Math.round((row.total_km_caminando * 1000) / 0.75)
          : (row.total_km > 0 && desglose.length === 0 ? row.total_pasos_raw : 0));

    const segundosCaminando = (row.total_segundos_caminando !== undefined && row.total_segundos_caminando !== null && row.total_segundos_caminando > 0)
      ? row.total_segundos_caminando
      : 0;

    const modoPrincipal = (desglose && desglose.length > 0)
      ? {
          tipo: desglose[0].tipo,
          nombre: desglose[0].nombre,
          icono: desglose[0].icono,
          emoji: desglose[0].emoji,
          esCaminar: MODE_META[desglose[0].tipo]?.esCaminar ?? (desglose[0].tipo === 'walking')
        }
      : { tipo: 'walking', nombre: 'A pie', icono: 'fa-solid fa-person-walking', emoji: '🚶', esCaminar: true };

    const totalSegundos = (row.total_segundos_raw && row.total_segundos_raw > 0)
      ? row.total_segundos_raw
      : (row.total_segundos && row.total_segundos > 0 ? row.total_segundos : segundosCaminando);

    const viajeConImagenUrl = {
      ...row,
      en_viaje_de: row.en_viaje_de || '🏖️ Vacaciones',
      imagen_url: imagenUrl,
      foto_fallback_url: fallbackUrl,
      audio_url: row.audio ? `${req.protocol}://${req.get('host')}/uploads/${row.audio}` : null,
      desglose_transporte: desglose,
      desglose_actividades: desgloseActs,
      modo_principal: modoPrincipal,
      total_pasos: pasosCaminando,
      total_segundos: totalSegundos,
      total_pasos_caminando: pasosCaminando,
      total_segundos_caminando: segundosCaminando,
      total_km_caminando: row.total_km_caminando || 0
    };

    res.json(viajeConImagenUrl);
  });
});

// GET rangos de fechas de itinerarios de un viaje
app.get('/viajes/:id/rangos-fechas', (req, res) => {
  const { id } = req.params;

  console.log(`📅 Obteniendo rangos de fechas para viaje ${id}...`);

  const sql = `
    SELECT fechaInicio, fechaFin, descripcionGeneral, destinosPorDia 
    FROM ItinerarioGeneral 
    WHERE viajePrevistoId = ? 
    ORDER BY fechaInicio ASC
  `;

  db.all(sql, [id], (err, itinerarios) => {
    if (err) {
      console.error('❌ Error obteniendo itinerarios:', err.message);
      return res.status(500).json({ error: err.message });
    }

    if (!itinerarios || itinerarios.length === 0) {
      return res.json({ rangos: [], total: 0 });
    }

    // Función para detectar rangos consecutivos
    const rangos = [];
    let rangoActual = {
      inicio: itinerarios[0].fechaInicio,
      fin: itinerarios[0].fechaInicio,
      dias: 1,
      descripcion: itinerarios[0].descripcionGeneral || '',
      destinos: itinerarios[0].destinosPorDia || ''
    };

    for (let i = 1; i < itinerarios.length; i++) {
      const fechaAnterior = new Date(rangoActual.fin);
      const fechaActual = new Date(itinerarios[i].fechaInicio);

      // Calcular diferencia en días
      const diffTime = fechaActual.getTime() - fechaAnterior.getTime();
      const diffDays = diffTime / (1000 * 60 * 60 * 24);

      if (diffDays === 1) {
        // Consecutivo: extender el rango actual
        rangoActual.fin = itinerarios[i].fechaInicio;
        rangoActual.dias++;
      } else if (diffDays === 0) {
        // ✨ NUEVO: Múltiples itinerarios en la misma fecha
        // Combinar descripciones y destinos sin romper el rango
        if (itinerarios[i].descripcionGeneral && rangoActual.descripcion && !rangoActual.descripcion.includes(itinerarios[i].descripcionGeneral)) {
          rangoActual.descripcion += ' | ' + itinerarios[i].descripcionGeneral;
        }
        if (itinerarios[i].destinosPorDia && rangoActual.destinos && !rangoActual.destinos.includes(itinerarios[i].destinosPorDia)) {
          rangoActual.destinos += ' | ' + itinerarios[i].destinosPorDia;
        }
      } else {
        // No consecutivo: guardar rango actual y empezar uno nuevo
        rangos.push({ ...rangoActual });
        rangoActual = {
          inicio: itinerarios[i].fechaInicio,
          fin: itinerarios[i].fechaInicio,
          dias: 1,
          descripcion: itinerarios[i].descripcionGeneral || '',
          destinos: itinerarios[i].destinosPorDia || ''
        };
      }
    }

    // Añadir último rango
    rangos.push(rangoActual);

    console.log(`✅ Rangos calculados (${rangos.length}):`, rangos);

    res.json({
      rangos,
      total: itinerarios.length
    });
  });
});


// Ruta para agregar un nuevo viaje
app.post('/viajes', upload.fields([{ name: 'imagen', maxCount: 1 }, { name: 'audio', maxCount: 1 }]), (req, res) => {
  const { nombre, destino, fecha_inicio, fecha_fin, descripcion, en_viaje_de } = req.body;
  const imagen = req.files?.imagen ? req.files.imagen[0].filename : null;
  const audio = req.files?.audio ? req.files.audio[0].filename : null;
  const motivo = en_viaje_de || '🏖️ Vacaciones';

  console.log('📸 Imagen recibida:', req.files?.imagen?.[0]);
  console.log('🎵 Audio recibido:', req.files?.audio?.[0]);
  console.log('📝 Datos recibidos:', { nombre, destino, fecha_inicio, fecha_fin, descripcion, en_viaje_de: motivo });

  db.run(
    'INSERT INTO viajes (nombre, destino, fecha_inicio, fecha_fin, imagen, audio, descripcion, en_viaje_de) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [nombre, destino, fecha_inicio, fecha_fin, imagen, audio, descripcion, motivo],
    function (err) {
      if (err) {
        console.error('❌ Error al insertar viaje:', err);
        res.status(500).json({ error: err.message });
        return;
      }
      console.log('✅ Viaje creado con ID:', this.lastID);
      res.status(201).json({
        id: this.lastID,
        message: 'Viaje creado exitosamente',
        imagen: imagen,
        audio: audio,
        descripcion: descripcion,
        en_viaje_de: motivo
      });
    }
  );
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// RUTA: CREAR VIAJE RÁPIDO / BORRADOR PARA RESCATE O EDICIÓN MANUAL
// POST /viajes/crear-borrador y POST /api/viajes/crear-borrador
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
const handleCrearViajeBorrador = async (req, res) => {
  try {
    const {
      nombre = `Ruta Manual Rescate - ${new Date().toLocaleDateString('es-ES')}`,
      destino = 'Destino por Asignar',
      fecha_inicio = new Date().toISOString().split('T')[0],
      fecha_fin = new Date().toISOString().split('T')[0],
      descripcion = 'Borrador rápido para diseño de ruta GPX en mapa',
      en_viaje_de = '🏖️ Vacaciones'
    } = req.body || {};

    console.log('⚡ [RESCATE] Creando viaje borrador silencioso:', { nombre, destino, fecha_inicio, en_viaje_de });

    // 1. Insertar viaje con estado = 'borrador'
    const insertViajeSql = `
      INSERT INTO viajes (nombre, destino, fecha_inicio, fecha_fin, descripcion, estado, en_viaje_de)
      VALUES (?, ?, ?, ?, ?, 'borrador', ?)
    `;
    const viajeResult = await dbQuery.run(insertViajeSql, [
      nombre, destino, fecha_inicio, fecha_fin, descripcion, en_viaje_de
    ]);
    const viajeId = viajeResult.lastID;

    // 2. Insertar ItinerarioGeneral (Día 1)
    const insertItinSql = `
      INSERT INTO ItinerarioGeneral 
      (viajePrevistoId, fechaInicio, fechaFin, duracionDias, destinosPorDia, descripcionGeneral, horaInicio, horaFin, tipoDeViaje)
      VALUES (?, ?, ?, 1, ?, 'Día 1 inicializado para ruta', '09:00', '20:00', 'costa')
    `;
    const itinResult = await dbQuery.run(insertItinSql, [
      viajeId, fecha_inicio, fecha_fin, JSON.stringify([destino])
    ]);
    const itinerarioId = itinResult.lastID;

    // 3. Insertar Actividad inicial asociada para que el track editor la use inmediatamente
    // Obtener un tipo de actividad válido (primer id de TiposActividad o 1)
    const primerTipo = await dbQuery.get('SELECT id FROM TiposActividad LIMIT 1');
    const tipoActividadId = primerTipo?.id || 1;

    const insertActSql = `
      INSERT INTO actividades 
      (viajePrevistoId, itinerarioId, tipoActividadId, nombre, descripcion, horaInicio, horaFin, fechaCreacion)
      VALUES (?, ?, ?, 'Ruta Día 1', 'Trazado manual en mapa', '09:00', '20:00', datetime('now'))
    `;
    const actResult = await dbQuery.run(insertActSql, [
      viajeId, itinerarioId, tipoActividadId
    ]);
    const actividadId = actResult.lastID;

    console.log(`✅ [RESCATE] Viaje borrador creado exitosamente: Viaje #${viajeId}, Itinerario #${itinerarioId}, Actividad #${actividadId}`);

    res.status(201).json({
      id: viajeId,
      nombre,
      destino,
      fecha_inicio,
      fecha_fin,
      descripcion,
      estado: 'borrador',
      en_viaje_de,
      itinerarioId,
      actividadId
    });
  } catch (error) {
    console.error('❌ [RESCATE] Error al crear viaje borrador:', error);
    res.status(500).json({ error: 'Error al crear el viaje rápido borrador', detalles: error.message });
  }
};

app.post('/viajes/crear-borrador', handleCrearViajeBorrador);
app.post('/api/viajes/crear-borrador', handleCrearViajeBorrador);

// Ruta para actualizar un viaje
app.put('/viajes/:id', upload.fields([{ name: 'imagen', maxCount: 1 }, { name: 'audio', maxCount: 1 }]), (req, res) => {
  const { id } = req.params;
  const { nombre, destino, fecha_inicio, fecha_fin, descripcion, imagen_actual, audio_actual, en_viaje_de } = req.body;

  // Si se subió nueva imagen, usarla. Si no, mantener la actual
  const imagen = req.files?.imagen ? req.files.imagen[0].filename : imagen_actual;
  // Si se subió nuevo audio, usarlo. Si no, mantener el actual
  const audio = req.files?.audio ? req.files.audio[0].filename : audio_actual;
  const motivo = en_viaje_de || '🏖️ Vacaciones';

  console.log('🔄 Actualizando viaje ID:', id);
  console.log('📸 Imagen:', imagen);
  console.log('🎵 Audio:', audio);
  console.log('📝 Datos recibidos:', { nombre, destino, fecha_inicio, fecha_fin, descripcion, en_viaje_de: motivo });

  db.run(
    'UPDATE viajes SET nombre = ?, destino = ?, fecha_inicio = ?, fecha_fin = ?, imagen = ?, audio = ?, descripcion = ?, en_viaje_de = ? WHERE id = ?',
    [nombre, destino, fecha_inicio, fecha_fin, imagen, audio, descripcion, motivo, id],
    function (err) {
      if (err) {
        console.error('❌ Error al actualizar viaje:', err);
        res.status(500).json({ error: err.message });
        return;
      }
      console.log('✅ Viaje actualizado. Cambios:', this.changes);
      res.status(200).json({
        changes: this.changes,
        message: 'Viaje actualizado exitosamente',
        imagen: imagen,
        audio: audio,
        descripcion: descripcion,
        en_viaje_de: motivo
      });
    }
  );
});

// Ruta para obtener la imagen de un viaje
app.get('/viajes/:id/imagen', (req, res) => {
  const { id } = req.params;

  db.get('SELECT imagen FROM viajes WHERE id = ?', [id], (err, row) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }

    if (!row || !row.imagen) {
      res.status(404).json({ error: 'Imagen no encontrada' });
      return;
    }

    const imagePath = path.join(uploadsPath, row.imagen);

    // Verificar que el archivo existe
    if (fs.existsSync(imagePath)) {
      res.sendFile(imagePath);
    } else {
      res.status(404).json({ error: 'Archivo de imagen no encontrado' });
    }
  });
});

// Ruta para eliminar un viaje
app.delete('/viajes/:id', async (req, res) => {
  const id = req.params.id;

  try {
    console.log(`🗑️ Iniciando eliminación integral del viaje ${id}...`);

    // 0. Obtener datos del viaje para limpiar recursos de portada
    const viaje = await dbQuery.get('SELECT imagen, audio FROM viajes WHERE id = ?', [id]);
    if (!viaje) {
      return res.status(404).json({ error: 'Viaje no encontrado' });
    }

    // 1. Eliminar archivos de portada (vía unlinked individual ya que suelen estar en raíz de uploads)
    [viaje.imagen, viaje.audio].forEach(fileName => {
      if (fileName) {
        try {
          const fullPath = path.isAbsolute(fileName) ? fileName : path.join(uploadsPath, fileName);
          if (fs.existsSync(fullPath)) {
            fs.unlinkSync(fullPath);
            console.log(`  📄 Recurso de portada eliminado: ${fileName}`);
          }
        } catch (e) { console.warn(`  ⚠️ Error eliminando recurso viaje: ${fileName}`); }
      }
    });

    // 2. Eliminar carpeta física del viaje (Limpia GPX, Mapas y Fotos de actividades de un golpe)
    const viajeFolder = path.join(uploadsPath, id.toString());
    if (fs.existsSync(viajeFolder)) {
      try {
        fs.rmSync(viajeFolder, { recursive: true, force: true });
        console.log(`  📂 Carpeta de viaje eliminada (limpieza total de multimedia): ${viajeFolder}`);
      } catch (e) { console.warn(`  ⚠️ Error eliminando la carpeta del viaje: ${viajeFolder}`); }
    }

    // 3. Borrar de la Base de Datos
    // Gracias al PRAGMA foreign_keys = ON, esto borrará automáticamente en cascada:
    // ItinerarioGeneral -> actividades -> archivos -> archivos_asociados
    const result = await dbQuery.run('DELETE FROM viajes WHERE id = ?', [id]);

    console.log(`✅ Viaje ${id} eliminado correctamente de la BD.`);

    res.json({
      success: true,
      mensaje: `Viaje ${id} y todos sus recursos eliminados correctamente`,
      cambios: result.changes
    });

  } catch (error) {
    console.error(`❌ Error fatal eliminando viaje ${id}:`, error.message);
    res.status(500).json({ error: `Error interno al eliminar viaje: ${error.message}` });
  }
});


// Función auxiliar para detectar y clasificar conflictos al unificar destinos
function analizarConflictos(actividadesPorFecha) {
  let estado = 'OK';
  const conflictos = {};

  for (const fecha in actividadesPorFecha) {
    const acts = actividadesPorFecha[fecha];
    let gpxSets = new Set();
    let overlapDetected = false;
    let isDiaCompletoPresent = false;
    let parciales = [];

    // Recolectar GPX y Día Completo
    for (const act of acts) {
      if (act.rutaGpxCompleto) gpxSets.add(act.rutaGpxCompleto);
      if (act.horaInicio === '00:00' && act.horaFin === '23:59') {
        isDiaCompletoPresent = true;
      }
    }

    // Detectar solapamientos reales
    const actsSorted = [...acts].sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
    for (let i = 0; i < actsSorted.length - 1; i++) {
      for (let j = i + 1; j < actsSorted.length; j++) {
        const actA = actsSorted[i];
        const actB = actsSorted[j];

        // Solapamiento: A termina después del inicio de B Y B termina después del inicio de A
        // Esto cubre horas idénticas o solapamientos parciales
        if (actA.horaFin > actB.horaInicio && actB.horaFin > actA.horaInicio) {
          overlapDetected = true;
          const isA_Full = (actA.horaInicio === '00:00' && actA.horaFin === '23:59');
          const isB_Full = (actB.horaInicio === '00:00' && actB.horaFin === '23:59');

          if (isA_Full && !isB_Full) parciales.push(`${actB.horaInicio}-${actB.horaFin}`);
          if (isB_Full && !isA_Full) parciales.push(`${actA.horaInicio}-${actA.horaFin}`);
          if (!isA_Full && !isB_Full) parciales.push(`${actA.horaInicio}-${actA.horaFin} y ${actB.horaInicio}-${actB.horaFin}`);
        }
      }
    }

    const isGpxConflict = gpxSets.size > 1;

    // Evaluar reglas del grupo-fecha
    if (overlapDetected || isGpxConflict) {
      estado = 'CONFLICTO_RESOLUBLE';
      const canFuse = isDiaCompletoPresent && !isGpxConflict;

      conflictos[fecha] = {
        rangoDiaCompleto: isDiaCompletoPresent ? '00:00-23:59' : 'No hay día completo',
        rangoParcial: parciales.length > 0 ? parciales.join(', ') : 'No hay solapamiento',
        detalleGPX: isGpxConflict ? 'Existen GPX distintos' : (gpxSets.size === 1 ? 'Se heredaría el GPX' : 'Ninguno tiene GPX'),
        opcionesPermitidas: canFuse
          ? ['mismo_viaje_itinerarios_separados', 'fusionar_dia_completo']
          : ['mismo_viaje_itinerarios_separados'],
        motivo: isGpxConflict
          ? 'GPX distintos obligan a mantener itinerarios separados.'
          : (!isDiaCompletoPresent ? 'No hay un itinerario de día completo para absorber las parciales.' : 'Solapamiento de horarios.')
      };
    }
  }

  return { estado, conflictos };
}

// Ruta para unificar viajes por destino
app.post('/viajes/unificar', async (req, res) => {
  try {
    console.log('🔄 Iniciando unificación de viajes...');

    // Recibir las resoluciones del usuario
    const { resoluciones = [] } = req.body || {};

    // 1. Obtener todos los viajes
    const viajes = await new Promise((resolve, reject) => {
      db.all('SELECT * FROM viajes', [], (err, rows) => err ? reject(err) : resolve(rows));
    });

    // 2. Agrupar por destino (normalizado)
    const grupos = {};
    viajes.forEach(v => {
      if (!v.destino) return;
      const destinoNorm = v.destino.trim().toLowerCase();
      if (!grupos[destinoNorm]) grupos[destinoNorm] = [];
      grupos[destinoNorm].push(v);
    });

    // 3. Filtrar solo los que tienen duplicados
    const gruposDuplicados = Object.values(grupos).filter(g => g.length > 1);

    if (gruposDuplicados.length === 0) {
      return res.json({ success: true, message: 'No se encontraron viajes para unificar', unificados: 0, errores: [], conflictos: [] });
    }

    console.log(`📋 Encontrados ${gruposDuplicados.length} grupos de destinos duplicados`);
    let unificadosCount = 0;
    const errores = [];
    const conflictos = [];

    // 4. Procesar cada grupo transaccionalmente (lógica secuencial)
    for (const grupo of gruposDuplicados) {
      const maestro = grupo[0]; // Tomamos el primero como maestro
      const secundarios = grupo.slice(1);
      const todosIds = grupo.map(v => v.id);

      console.log(`  🔹 Procesando grupo "${maestro.destino}" (Maestro ID: ${maestro.id}, Secundarios: ${secundarios.map(s => s.id).join(', ')})`);

      // 4.1 Validar colisiones de horario en TODO el grupo
      const actividades = await new Promise((resolve, reject) => {
        const placeholders = todosIds.map(() => '?').join(',');
        const query = `
          SELECT a.id, a.nombre, a.horaInicio, a.horaFin, a.rutaGpxCompleto, a.rutaMapaCompleto, a.rutaManifest, a.rutaEstadisticas, i.fechaInicio, i.viajePrevistoId 
          FROM actividades a 
          JOIN ItinerarioGeneral i ON a.itinerarioId = i.id 
          WHERE i.viajePrevistoId IN (${placeholders})
        `;
        db.all(query, todosIds, (err, rows) => err ? reject(err) : resolve(rows || []));
      });

      const actividadesPorFecha = {};
      actividades.forEach(act => {
        if (!actividadesPorFecha[act.fechaInicio]) actividadesPorFecha[act.fechaInicio] = [];
        actividadesPorFecha[act.fechaInicio].push(act);
      });

      // Llamar a la nueva función de análisis
      const analisis = analizarConflictos(actividadesPorFecha);

      if (analisis.estado === 'CONFLICTO_RESOLUBLE') {
        const fechasConflictivas = Object.keys(analisis.conflictos);
        let faltaConfirmacion = false;
        let rechazado = false;

        // Comprobar si el usuario aportó resolución para todos los conflictos
        for (const fecha of fechasConflictivas) {
          const conflicto = analisis.conflictos[fecha];
          const idResolucion = `${maestro.id}_${fecha}`;
          const resUsuario = resoluciones.find(r => r.idResolucion === idResolucion);

          if (!resUsuario) {
            // ✨ NUEVO: Si la única opción viable es el Modo Seguro, auto-resolverlo sin preguntar
            if (conflicto.opcionesPermitidas.length === 1 && conflicto.opcionesPermitidas[0] === 'mismo_viaje_itinerarios_separados') {
              resoluciones.push({ idResolucion, modoUnificacion: 'mismo_viaje_itinerarios_separados', auto: true });
              console.log(`    -> Auto-resolviendo conflicto de GPX/Solape en ${fecha} a MODO 2 (Itinerarios Separados).`);
            } else {
              faltaConfirmacion = true;
              conflictos.push({
                idResolucion,
                grupoId: maestro.id,
                destino: maestro.destino,
                fecha: fecha,
                maestroId: maestro.id,
                secundariosIds: secundarios.map(s => s.id),
                ...conflicto
              });
            }
          } else if (resUsuario.modoUnificacion === 'omitir') {
            rechazado = true;
          }
        }

        if (rechazado) {
          console.log(`  🚫 Grupo "${maestro.destino}" abortado porque un conflicto fue omitido por el usuario.`);
          errores.push({ destino: maestro.destino, error: "Unificación omitida por el usuario." });
          continue; // Saltar el grupo entero
        }

        // Si falta alguna confirmación, pausamos este grupo (esperando a que el frontend pregunte)
        if (faltaConfirmacion) {
          console.log(`  ⏳ Pausando grupo "${maestro.destino}" por requerir decisión del usuario.`);
          continue;
        }
      }

      // 📸 Capturar snapshot completo pre-unificación para permitir DESHACER (rollback)
      try {
        const placeholders = todosIds.map(() => '?').join(',');
        const snapshotViajes = await new Promise((resolve, reject) => {
          db.all(`SELECT * FROM viajes WHERE id IN (${placeholders})`, todosIds, (err, rows) => err ? reject(err) : resolve(rows || []));
        });
        const snapshotItinerarios = await new Promise((resolve, reject) => {
          db.all(`SELECT * FROM ItinerarioGeneral WHERE viajePrevistoId IN (${placeholders})`, todosIds, (err, rows) => err ? reject(err) : resolve(rows || []));
        });
        const snapshotActividades = await new Promise((resolve, reject) => {
          db.all(`SELECT * FROM actividades WHERE viajePrevistoId IN (${placeholders})`, todosIds, (err, rows) => err ? reject(err) : resolve(rows || []));
        });
        const snapshotArchivos = await new Promise((resolve, reject) => {
          db.all(`SELECT a.* FROM archivos a JOIN actividades act ON a.actividadId = act.id WHERE act.viajePrevistoId IN (${placeholders})`, todosIds, (err, rows) => err ? reject(err) : resolve(rows || []));
        });
        const snapshotArchivosAsociados = await new Promise((resolve, reject) => {
          db.all(`SELECT aa.* FROM archivos_asociados aa JOIN archivos a ON aa.archivoPrincipalId = a.id JOIN actividades act ON a.actividadId = act.id WHERE act.viajePrevistoId IN (${placeholders})`, todosIds, (err, rows) => err ? reject(err) : resolve(rows || []));
        });

        const snapshotJson = JSON.stringify({
          destino: maestro.destino,
          maestroId: maestro.id,
          secundariosIds: secundarios.map(s => s.id),
          viajes: snapshotViajes,
          itinerarios: snapshotItinerarios,
          actividades: snapshotActividades,
          archivos: snapshotArchivos,
          archivosAsociados: snapshotArchivosAsociados
        });

        await new Promise((resolve, reject) => {
          db.run(
            `INSERT INTO historial_unificaciones (destino, snapshotJson, estado) VALUES (?, ?, 'APLICADO')`,
            [maestro.destino, snapshotJson],
            function (err) { err ? reject(err) : resolve(this.lastID); }
          );
        });
        console.log(`  📸 Snapshot guardado en historial_unificaciones para "${maestro.destino}"`);
      } catch (snapErr) {
        console.error("  ⚠️ Error guardando snapshot de unificación:", snapErr);
      }

      // 4.2 Ejecutar Unificación
      for (const viajeSecundario of secundarios) {
        // Obtener itinerarios del secundario
        const itinerariosSec = await new Promise((resolve, reject) => {
          db.all('SELECT * FROM ItinerarioGeneral WHERE viajePrevistoId = ?', [viajeSecundario.id], (err, rows) => err ? reject(err) : resolve(rows || []));
        });

        for (const itinSec of itinerariosSec) {
          // Verificar la resolución del usuario para este itinerario (si hubo conflicto)
          const idResolucion = `${maestro.id}_${itinSec.fechaInicio}`;
          const resUsuario = resoluciones.find(r => r.idResolucion === idResolucion);
          const modoUnificacion = resUsuario ? resUsuario.modoUnificacion : null;

          if (modoUnificacion === 'mismo_viaje_itinerarios_separados') {
            // MODO 2: Mantener separados. Cambiamos el viajePrevistoId al maestro y listo (las rutas físicas se actualizarán al final).
            console.log(`    -> MODO 2: Trasladando itinerario ${itinSec.fechaInicio} al maestro (Manteniendo independencia)`);

            // ✨ RENOMBRADO SEGURO DE ACTIVIDADES
            const actsMaestro = await new Promise((resolve, reject) => {
              db.all(`SELECT a.* FROM actividades a 
                       JOIN ItinerarioGeneral i ON a.itinerarioId = i.id 
                       WHERE i.viajePrevistoId = ? AND i.fechaInicio = ?`,
                [maestro.id, itinSec.fechaInicio], (err, rows) => err ? reject(err) : resolve(rows || []));
            });

            const actsSec = await new Promise((resolve, reject) => {
              db.all('SELECT * FROM actividades WHERE itinerarioId = ?', [itinSec.id], (err, rows) => err ? reject(err) : resolve(rows || []));
            });

            for (const act of actsSec) {
              let nuevoNombre = act.nombre;
              const isNombreVacio = !nuevoNombre || nuevoNombre.trim() === '';

              if (isNombreVacio) {
                nuevoNombre = `${maestro.destino} - ${act.horaInicio} a ${act.horaFin}`;
              }

              if (nuevoNombre !== act.nombre) {
                await new Promise((resolve, reject) => {
                  db.run('UPDATE actividades SET nombre = ? WHERE id = ?', [nuevoNombre, act.id], err => err ? reject(err) : resolve());
                });
              }
            }

            // ✨ RENOMBRADO SEGURO DE ITINERARIO
            const isDescVacia = !itinSec.descripcionGeneral || itinSec.descripcionGeneral.trim() === '';
            const descFinal = isDescVacia
              ? `Itinerario separado dentro del viaje a ${maestro.destino} para conservar GPX y archivos independientes.`
              : itinSec.descripcionGeneral;

            await new Promise((resolve, reject) => {
              db.run('UPDATE ItinerarioGeneral SET viajePrevistoId = ?, descripcionGeneral = ? WHERE id = ?', [maestro.id, descFinal, itinSec.id], err => err ? reject(err) : resolve());
            });
            await new Promise((resolve, reject) => {
              db.run('UPDATE actividades SET viajePrevistoId = ? WHERE itinerarioId = ?', [maestro.id, itinSec.id], err => err ? reject(err) : resolve());
            });
            continue; // Skip the rest of the fusion logic for this itinerary
          }

          // Buscar si el Maestro ya tiene itinerario en esa fecha para Fusión normal o Modo 1
          const itinMaestro = await new Promise((resolve, reject) => {
            db.get(
              'SELECT * FROM ItinerarioGeneral WHERE viajePrevistoId = ? AND fechaInicio = ?',
              [maestro.id, itinSec.fechaInicio],
              (err, row) => err ? reject(err) : resolve(row)
            );
          });

          if (itinMaestro) {
            // MODO 1 o Normal (FUSIONAR)
            console.log(`    -> Fusionando itinerario ${itinSec.fechaInicio} (ID ${itinSec.id} -> ${itinMaestro.id})`);
            await new Promise((resolve, reject) => {
              db.run(
                'UPDATE actividades SET itinerarioId = ?, viajePrevistoId = ? WHERE itinerarioId = ?',
                [itinMaestro.id, maestro.id, itinSec.id],
                (err) => err ? reject(err) : resolve()
              );
            });
            // Las rutas de los archivos y GPX se actualizan de forma global y segura al final del bucle del viajeSecundario.
            // Eliminar itinerario secundario
            await new Promise((resolve, reject) => {
              db.run('DELETE FROM ItinerarioGeneral WHERE id = ?', [itinSec.id], err => err ? reject(err) : resolve());
            });

            // ✨ NUEVO: DEDUPLICAR ACTIVIDADES Y ARCHIVOS EN EL MAESTRO (Y FUSIONAR FORZADOS)
            console.log(`    -> Limpiando duplicados y fusionando en itinerario maestro...`);
            const actsMaestro = await new Promise((resolve, reject) => {
              db.all('SELECT * FROM actividades WHERE itinerarioId = ? ORDER BY horaInicio ASC', [itinMaestro.id], (err, rows) => err ? reject(err) : resolve(rows || []));
            });

            // Verificar si hay una actividad 00:00-23:59 a la cual fusionar las parciales
            const actDiaCompleto = actsMaestro.find(a => a.horaInicio === '00:00' && a.horaFin === '23:59');

            if (actDiaCompleto) {
              console.log(`      -> Detectada actividad maestro de día completo. Fusionando parciales en ID ${actDiaCompleto.id}...`);
              for (const act of actsMaestro) {
                if (act.id !== actDiaCompleto.id) {
                  console.log(`        -> Absorbiendo actividad parcial "${act.nombre}" (ID ${act.id})...`);
                  // Mover archivos
                  await new Promise((resolve, reject) => {
                    db.run('UPDATE archivos SET actividadId = ? WHERE actividadId = ?', [actDiaCompleto.id, act.id], err => err ? reject(err) : resolve());
                  });
                  // Heredar GPX si el maestro no tiene pero la parcial sí
                  if (!actDiaCompleto.rutaGpxCompleto && act.rutaGpxCompleto) {
                    await new Promise((resolve, reject) => {
                      db.run('UPDATE actividades SET rutaGpxCompleto = ?, rutaMapaCompleto = ?, rutaManifest = ?, rutaEstadisticas = ? WHERE id = ?',
                        [act.rutaGpxCompleto, act.rutaMapaCompleto, act.rutaManifest, act.rutaEstadisticas, actDiaCompleto.id], err => err ? reject(err) : resolve());
                    });
                    actDiaCompleto.rutaGpxCompleto = act.rutaGpxCompleto; // Actualizar ref en memoria
                  }
                  // Eliminar la actividad parcial
                  await new Promise((resolve, reject) => {
                    db.run('DELETE FROM actividades WHERE id = ?', [act.id], err => err ? reject(err) : resolve());
                  });
                }
              }
            } else {
              // Deduplicación normal exacta
              const actsVistas = {};
              for (const act of actsMaestro) {
                const key = `${act.nombre || ''}_${act.horaInicio}_${act.horaFin}`.toLowerCase();
                if (!actsVistas[key]) {
                  actsVistas[key] = act;
                } else {
                  const masterAct = actsVistas[key];
                  console.log(`      -> Fusionando actividad duplicada exacta: "${act.nombre}" (ID ${act.id} -> ${masterAct.id})`);

                  // Mover archivos evitando duplicados en BD
                  const archivosSec = await new Promise((resolve, reject) => {
                    db.all('SELECT * FROM archivos WHERE actividadId = ?', [act.id], (err, rows) => err ? reject(err) : resolve(rows || []));
                  });

                  for (const f of archivosSec) {
                    const existe = await new Promise((resolve, reject) => {
                      db.get('SELECT id FROM archivos WHERE actividadId = ? AND nombreArchivo = ? AND tipo = ?', [masterAct.id, f.nombreArchivo, f.tipo], (err, row) => err ? reject(err) : resolve(row));
                    });
                    if (existe) {
                      await new Promise((resolve, reject) => {
                        db.run('DELETE FROM archivos WHERE id = ?', [f.id], err => err ? reject(err) : resolve());
                      });
                    } else {
                      await new Promise((resolve, reject) => {
                        db.run('UPDATE archivos SET actividadId = ? WHERE id = ?', [masterAct.id, f.id], err => err ? reject(err) : resolve());
                      });
                    }
                  }
                  // Eliminar actividad secundaria
                  await new Promise((resolve, reject) => {
                    db.run('DELETE FROM actividades WHERE id = ?', [act.id], err => err ? reject(err) : resolve());
                  });
                }
              }
            }
          } else {
            // REASIGNAR
            console.log(`    -> Reasignando itinerario ${itinSec.fechaInicio} al maestro`);
            await new Promise((resolve, reject) => {
              db.run(
                'UPDATE ItinerarioGeneral SET viajePrevistoId = ? WHERE id = ?',
                [maestro.id, itinSec.id],
                (err) => err ? reject(err) : resolve()
              );
            });
            await new Promise((resolve, reject) => {
              db.run(
                'UPDATE actividades SET viajePrevistoId = ? WHERE itinerarioId = ?',
                [maestro.id, itinSec.id],
                (err) => err ? reject(err) : resolve()
              );
            });
            // Las rutas de los archivos y GPX se actualizan de forma global y segura al final del bucle del viajeSecundario.
          }
        }

        // ✨ NUEVO: MIGRACIÓN DE ARCHIVOS Y ACTUALIZACIÓN DE RUTAS
        console.log(`\n📦 Migrando archivos del viaje ${viajeSecundario.id} al viaje ${maestro.id}...`);

        const carpetaSecundaria = path.join(uploadsPath, viajeSecundario.id.toString());
        const carpetaMaestra = path.join(uploadsPath, maestro.id.toString());

        if (fs.existsSync(carpetaSecundaria)) {
          // Crear carpeta maestra si no existe
          if (!fs.existsSync(carpetaMaestra)) {
            fs.mkdirSync(carpetaMaestra, { recursive: true });
            console.log(`    ✅ Carpeta maestra creada: ${carpetaMaestra}`);
          }

          // Mover cada subcarpeta de itinerario
          const itinerarios = fs.readdirSync(carpetaSecundaria);

          for (const itinerarioFolder of itinerarios) {
            const origenItinerario = path.join(carpetaSecundaria, itinerarioFolder);
            const destinoItinerario = path.join(carpetaMaestra, itinerarioFolder);

            if (fs.statSync(origenItinerario).isDirectory()) {
              // Si ya existe en destino, fusionar contenido
              if (fs.existsSync(destinoItinerario)) {
                console.log(`    🔀 Fusionando carpeta ${itinerarioFolder}...`);

                // Función recursiva para mover archivos
                const moverArchivosRecursivo = (origen, destino) => {
                  const elementos = fs.readdirSync(origen, { withFileTypes: true });

                  for (const elemento of elementos) {
                    const rutaOrigen = path.join(origen, elemento.name);
                    const rutaDestino = path.join(destino, elemento.name);

                    if (elemento.isDirectory()) {
                      // Crear directorio en destino si no existe
                      if (!fs.existsSync(rutaDestino)) {
                        fs.mkdirSync(rutaDestino, { recursive: true });
                      }
                      // Recursión para subdirectorios
                      moverArchivosRecursivo(rutaOrigen, rutaDestino);
                    } else {
                      // Mover archivo
                      fs.renameSync(rutaOrigen, rutaDestino);
                      console.log(`      ✓ Movido: ${elemento.name}`);
                    }
                  }
                };

                moverArchivosRecursivo(origenItinerario, destinoItinerario);

                // Eliminar carpeta origen vacía
                fs.rmSync(origenItinerario, { recursive: true, force: true });
              } else {
                // Mover carpeta completa
                fs.renameSync(origenItinerario, destinoItinerario);
                console.log(`    ✅ Carpeta movida: ${itinerarioFolder}`);
              }
            }
          }

          // Eliminar carpeta secundaria vacía
          try {
            fs.rmSync(carpetaSecundaria, { recursive: true, force: true });
            console.log(`    🗑️ Carpeta secundaria eliminada: ${carpetaSecundaria}`);
          } catch (e) {
            console.warn(`    ⚠️ No se pudo eliminar carpeta: ${e.message}`);
          }
        }

        // ✨ NUEVO: ACTUALIZAR RUTAS EN BASE DE DATOS DE FORMA SEGURA CON PARÁMETROS
        console.log(`\n🔄 Actualizando rutas en base de datos...`);

        const maestroPrefix = `${maestro.id}/`;
        const secPrefix = `${viajeSecundario.id}/`;
        const secPattern = `${viajeSecundario.id}/%`;

        // Actualizar tabla archivos
        const rutasActualizadas = await new Promise((resolve, reject) => {
          db.run(
            `UPDATE archivos 
             SET rutaArchivo = ? || SUBSTR(rutaArchivo, LENGTH(?) + 1) 
             WHERE rutaArchivo LIKE ?`,
            [maestroPrefix, secPrefix, secPattern],
            function (err) {
              if (err) return reject(err);
              console.log(`    ✅ Rutas actualizadas en archivos: ${this.changes} registros`);
              resolve(this.changes);
            }
          );
        });

        // Actualizar tabla archivos_asociados
        const rutasAsociadasActualizadas = await new Promise((resolve, reject) => {
          db.run(
            `UPDATE archivos_asociados 
             SET rutaArchivo = ? || SUBSTR(rutaArchivo, LENGTH(?) + 1) 
             WHERE rutaArchivo LIKE ?`,
            [maestroPrefix, secPrefix, secPattern],
            function (err) {
              if (err) return reject(err);
              console.log(`    ✅ Rutas actualizadas en archivos_asociados: ${this.changes} registros`);
              resolve(this.changes);
            }
          );
        });

        // Actualizar tabla actividades (rutas de GPX, mapas, etc.)
        const rutasActividadesActualizadas = await new Promise((resolve, reject) => {
          db.run(
            `UPDATE actividades 
             SET 
               rutaGpxCompleto = CASE WHEN rutaGpxCompleto LIKE ? THEN ? || SUBSTR(rutaGpxCompleto, LENGTH(?) + 1) ELSE rutaGpxCompleto END,
               rutaMapaCompleto = CASE WHEN rutaMapaCompleto LIKE ? THEN ? || SUBSTR(rutaMapaCompleto, LENGTH(?) + 1) ELSE rutaMapaCompleto END,
               rutaManifest = CASE WHEN rutaManifest LIKE ? THEN ? || SUBSTR(rutaManifest, LENGTH(?) + 1) ELSE rutaManifest END,
               rutaEstadisticas = CASE WHEN rutaEstadisticas LIKE ? THEN ? || SUBSTR(rutaEstadisticas, LENGTH(?) + 1) ELSE rutaEstadisticas END
             WHERE viajePrevistoId = ? AND (
               rutaGpxCompleto LIKE ? OR 
               rutaMapaCompleto LIKE ? OR 
               rutaManifest LIKE ? OR 
               rutaEstadisticas LIKE ?
             )`,
            [
              secPattern, maestroPrefix, secPrefix,
              secPattern, maestroPrefix, secPrefix,
              secPattern, maestroPrefix, secPrefix,
              secPattern, maestroPrefix, secPrefix,
              maestro.id,
              secPattern, secPattern, secPattern, secPattern
            ],
            function (err) {
              if (err) return reject(err);
              console.log(`    ✅ Rutas actualizadas en actividades: ${this.changes} registros`);
              resolve(this.changes);
            }
          );
        });

        // Eliminar viaje secundario
        console.log(`\n🗑️ Eliminando viaje secundario ${viajeSecundario.id}...`);

        // Limpiar imagen/audio del viaje si existen
        if (viajeSecundario.imagen) {
          try {
            const imagenPath = path.join(uploadsPath, viajeSecundario.imagen);
            if (fs.existsSync(imagenPath)) {
              fs.unlinkSync(imagenPath);
              console.log(`    ✅ Imagen eliminada: ${viajeSecundario.imagen}`);
            }
          } catch (e) {
            console.warn(`    ⚠️ Error eliminando imagen: ${e.message}`);
          }
        }

        if (viajeSecundario.audio) {
          try {
            const audioPath = path.join(uploadsPath, viajeSecundario.audio);
            if (fs.existsSync(audioPath)) {
              fs.unlinkSync(audioPath);
              console.log(`    ✅ Audio eliminado: ${viajeSecundario.audio}`);
            }
          } catch (e) {
            console.warn(`    ⚠️ Error eliminando audio: ${e.message}`);
          }
        }

        await new Promise((resolve, reject) => {
          db.run('DELETE FROM viajes WHERE id = ?', [viajeSecundario.id], err => {
            if (err) return reject(err);
            console.log(`    ✅ Viaje ${viajeSecundario.id} eliminado de la base de datos`);
            resolve();
          });
        });
      }

      unificadosCount++;
      console.log(`\n✅ Grupo "${maestro.destino}" unificado completamente.`);
    }

    res.json({
      success: true,
      unificados: unificadosCount,
      errores: errores,
      conflictos: conflictos,
      message: `Proceso completado. ${unificadosCount} grupos unificados. ${conflictos.length} requieren decisión.`
    });

  } catch (err) {
    console.error('❌ Error en unificación:', err);
    res.status(500).json({ error: err.message });
  }
});

// Endpoint para obtener la última unificación que se puede deshacer
app.get('/viajes/unificaciones/ultimo-historial', async (req, res) => {
  try {
    const ultimo = await new Promise((resolve, reject) => {
      db.get("SELECT id, fechaCreacion, destino, estado FROM historial_unificaciones WHERE estado = 'APLICADO' ORDER BY id DESC LIMIT 1", [], (err, row) => err ? reject(err) : resolve(row));
    });
    return res.json({ success: true, historial: ultimo || null });
  } catch (err) {
    console.error("❌ Error al obtener último historial de unificación:", err);
    return res.status(500).json({ error: err.message });
  }
});

// Endpoint para deshacer / rollback de unificación
app.post('/viajes/deshacer-unificacion', async (req, res) => {
  try {
    const { historialId } = req.body || {};
    let historial;

    if (historialId) {
      historial = await new Promise((resolve, reject) => {
        db.get("SELECT * FROM historial_unificaciones WHERE id = ? AND estado = 'APLICADO'", [historialId], (err, row) => err ? reject(err) : resolve(row));
      });
    } else {
      historial = await new Promise((resolve, reject) => {
        db.get("SELECT * FROM historial_unificaciones WHERE estado = 'APLICADO' ORDER BY id DESC LIMIT 1", [], (err, row) => err ? reject(err) : resolve(row));
      });
    }

    if (!historial) {
      return res.status(404).json({ error: 'No hay ninguna unificación activa para deshacer.' });
    }

    console.log(`🔄 Deshaciendo unificación ID: ${historial.id} (Destino: ${historial.destino})...`);
    const snapshot = JSON.parse(historial.snapshotJson);

    // 1. Restaurar viajes
    for (const v of snapshot.viajes || []) {
      await new Promise((resolve, reject) => {
        db.run(
          `INSERT OR REPLACE INTO viajes (id, nombre, destino, fecha_inicio, fecha_fin, imagen, audio, descripcion) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [v.id, v.nombre, v.destino, v.fecha_inicio, v.fecha_fin, v.imagen || '', v.audio || '', v.descripcion || ''],
          err => err ? reject(err) : resolve()
        );
      });
      console.log(`  ✅ Viaje ID ${v.id} ("${v.nombre}") restaurado.`);
    }

    // 2. Restaurar itinerarios
    for (const i of snapshot.itinerarios || []) {
      await new Promise((resolve, reject) => {
        db.run(
          `INSERT OR REPLACE INTO ItinerarioGeneral (id, viajePrevistoId, fechaInicio, fechaFin, descripcionGeneral) VALUES (?, ?, ?, ?, ?)`,
          [i.id, i.viajePrevistoId, i.fechaInicio, i.fechaFin, i.descripcionGeneral || ''],
          err => err ? reject(err) : resolve()
        );
      });
    }
    console.log(`  ✅ ${snapshot.itinerarios?.length || 0} itinerario(s) restaurados.`);

    // 3. Restaurar actividades
    for (const act of snapshot.actividades || []) {
      await new Promise((resolve, reject) => {
        db.run(
          `INSERT OR REPLACE INTO actividades (id, itinerarioId, viajePrevistoId, tipoActividadId, actividadDisponibleId, nombre, descripcion, horaInicio, horaFin, rutaGpxCompleto, rutaMapaCompleto, rutaManifest, rutaEstadisticas) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [act.id, act.itinerarioId, act.viajePrevistoId, act.tipoActividadId, act.actividadDisponibleId, act.nombre, act.descripcion || '', act.horaInicio, act.horaFin, act.rutaGpxCompleto || null, act.rutaMapaCompleto || null, act.rutaManifest || null, act.rutaEstadisticas || null],
          err => err ? reject(err) : resolve()
        );
      });
    }
    console.log(`  ✅ ${snapshot.actividades?.length || 0} actividad(es) restauradas.`);

    // 4. Restaurar archivos y mover ficheros en disco de vuelta
    for (const arc of snapshot.archivos || []) {
      await new Promise((resolve, reject) => {
        db.run(
          `INSERT OR REPLACE INTO archivos (id, actividadId, tipo, nombreArchivo, rutaArchivo, descripcion, fechaCreacion, fechaActualizacion, horaCaptura, version, geolocalizacion, metadatos, urlPoster) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [arc.id, arc.actividadId, arc.tipo, arc.nombreArchivo, arc.rutaArchivo, arc.descripcion || '', arc.fechaCreacion, arc.fechaActualizacion, arc.horaCaptura || '', arc.version || 1, arc.geolocalizacion || '', arc.metadatos || null, arc.urlPoster || null],
          err => err ? reject(err) : resolve()
        );
      });

      // Restaurar ubicación física de archivo en disco si fue movido
      if (arc.rutaArchivo) {
        const relPathOrig = arc.rutaArchivo.replace(/^uploads[\\\/]/, '').replace(/^\/+/, '');
        const targetPath = path.join(uploadsPath, relPathOrig);
        const fileName = path.basename(relPathOrig);

        const findAndMoveBack = (dir) => {
          if (!fs.existsSync(dir)) return false;
          const items = fs.readdirSync(dir, { withFileTypes: true });
          for (const item of items) {
            const fullItem = path.join(dir, item.name);
            if (item.isDirectory()) {
              if (findAndMoveBack(fullItem)) return true;
            } else if (item.name === fileName && fullItem !== targetPath) {
              fs.mkdirSync(path.dirname(targetPath), { recursive: true });
              fs.renameSync(fullItem, targetPath);
              console.log(`    📁 Fichero movido de vuelta: ${fullItem} -> ${targetPath}`);
              return true;
            }
          }
          return false;
        };

        if (!fs.existsSync(targetPath)) {
          findAndMoveBack(uploadsPath);
        }
      }
    }
    console.log(`  ✅ ${snapshot.archivos?.length || 0} archivo(s) restaurados.`);

    // 5. Restaurar archivos asociados
    for (const asoc of snapshot.archivosAsociados || []) {
      await new Promise((resolve, reject) => {
        db.run(
          `INSERT OR REPLACE INTO archivos_asociados (id, archivoPrincipalId, tipo, nombreArchivo, rutaArchivo, descripcion, fechaCreacion, metadatos) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [asoc.id, asoc.archivoPrincipalId, asoc.tipo, asoc.nombreArchivo, asoc.rutaArchivo, asoc.descripcion || '', asoc.fechaCreacion, asoc.metadatos || null],
          err => err ? reject(err) : resolve()
        );
      });
    }

    // 6. Marcar historial como DESHECHO
    await new Promise((resolve, reject) => {
      db.run("UPDATE historial_unificaciones SET estado = 'DESHECHO' WHERE id = ?", [historial.id], err => err ? reject(err) : resolve());
    });

    console.log(`✅ Unificación ID ${historial.id} deshecha con éxito.`);
    return res.json({
      success: true,
      message: `Se ha deshecho la unificación de "${historial.destino}". Todos los viajes y archivos fueron restaurados.`
    });

  } catch (err) {
    console.error("❌ Error al deshacer unificación:", err);
    return res.status(500).json({ error: "Error al deshacer unificación: " + err.message });
  }
});


// ----------------------------------------
// UNIFICAR ITINERARIOS DEL MISMO DÍA
// ----------------------------------------
app.post('/viajes/:id/unificar-itinerarios', async (req, res) => {
  const viajeId = req.params.id;
  const { opcion } = req.body; // 'A' (clustering) o 'B' (genérica)

  console.log(`🧹 Iniciando unificación de itinerarios para viaje ${viajeId}. Opción: ${opcion}`);

  try {
    await dbQuery.run('BEGIN TRANSACTION');

    // 1. Obtener todos los itinerarios del viaje
    const itinerarios = await dbQuery.all(
      'SELECT id, fechaInicio FROM ItinerarioGeneral WHERE viajePrevistoId = ? ORDER BY id ASC',
      [viajeId]
    );

    // 2. Agrupar por fecha
    const porFecha = {};
    itinerarios.forEach(it => {
      // Normalizar a YYYY-MM-DD para agrupar
      const fechaNorm = it.fechaInicio ? it.fechaInicio.split('T')[0].split(' ')[0].trim() : 'sin-fecha';
      if (!porFecha[fechaNorm]) porFecha[fechaNorm] = [];
      porFecha[fechaNorm].push(it);
    });

    console.log('📊 Grupos de fechas detectados en backend:', Object.keys(porFecha).map(k => `${k}: ${porFecha[k].length}`));

    let itinerariosProcesados = 0;
    let actividadesCreadas = 0;
    let archivosOmitidos = [];

    for (const fecha in porFecha) {
      const its = porFecha[fecha];
      if (its.length < 2) continue; // No hay duplicados en esta fecha

      const ids = its.map(it => it.id);
      const maestroId = ids[0];
      const secundariosIds = ids.slice(1);

      console.log(`  📅 Procesando fecha ${fecha}. Maestro: ${maestroId}, Secundarios: ${secundariosIds.join(', ')}`);

      // 3. Obtener todas las actividades de estos itinerarios
      const placeholders = ids.map(() => '?').join(',');
      const actividadesRes = await dbQuery.all(
        `SELECT id, horaInicio FROM actividades WHERE itinerarioId IN (${placeholders})`,
        ids
      );

      if (actividadesRes.length === 0) {
        // Si no hay actividades, simplemente borramos los itinerarios secundarios
        const deletePlaceholders = secundariosIds.map(() => '?').join(',');
        await dbQuery.run(
          `DELETE FROM ItinerarioGeneral WHERE id IN (${deletePlaceholders})`,
          secundariosIds
        );
        itinerariosProcesados += secundariosIds.length;
        continue;
      }

      const actIds = actividadesRes.map(a => a.id);
      const actPlaceholders = actIds.map(() => '?').join(',');

      // 4. Obtener todos los archivos de esas actividades
      const archivos = await dbQuery.all(
        `SELECT * FROM archivos WHERE actividadId IN (${actPlaceholders})`,
        actIds
      );

      if (opcion === 'B') {
        // --- OPCIÓN B: Actividad Genérica (00:00 - 23:59) ---
        // Crear una nueva actividad genérica
        const insertAct = await dbQuery.run(
          `INSERT INTO actividades (viajePrevistoId, itinerarioId, tipoActividadId, nombre, descripcion, horaInicio, horaFin, fechaCreacion)
           VALUES (?, ?, (SELECT id FROM TiposActividad LIMIT 1), 'Unificación del Día', 'Actividad generada automáticamente', '00:00', '23:59', datetime('now'))`,
          [viajeId, maestroId]
        );
        const nuevaActId = insertAct.lastID;
        actividadesCreadas++;

        // Mover todos los archivos a la nueva actividad, evadiendo duplicados por nombre
        const nombresEnMaestro = new Set();
        // 1. Ver archivos actuales del maestro (si los hubiera) - FIX: Join con actividades porque archivos no tiene itinerarioId
        const actualesMaestro = await dbQuery.all(
          'SELECT a.nombreArchivo FROM archivos a INNER JOIN actividades act ON a.actividadId = act.id WHERE act.itinerarioId = ?',
          [maestroId]
        );
        actualesMaestro.forEach(a => nombresEnMaestro.add(a.nombreArchivo));

        for (const archivo of archivos) {
          if (nombresEnMaestro.has(archivo.nombreArchivo)) {
            archivosOmitidos.push(archivo.nombreArchivo);
            continue;
          }
          await dbQuery.run('UPDATE archivos SET actividadId = ? WHERE id = ?', [nuevaActId, archivo.id]);
          nombresEnMaestro.add(archivo.nombreArchivo);
        }

        // Migrar también archivos vinculados a las actividades originales si hubiera una tabla de vinculación directa
        // En este esquema, archivos_asociados cuelgan de archivos, así que al mover el archivo, se mueve el conjunto.

      } else {
        // --- OPCIÓN A: Clustering por hora real ---
        // Clasificar archivos por timestamp
        const archivosConHora = archivos.map(f => {
          let mins = 0;
          if (f.horaCaptura && f.horaCaptura.includes(':')) {
            const [h, m] = f.horaCaptura.split(':').map(Number);
            mins = h * 60 + m;
          } else {
            // Fallback: usar horaInicio de la actividad original
            const origAct = actividadesRes.find(a => a.id === f.actividadId);
            if (origAct && origAct.horaInicio && origAct.horaInicio.includes(':')) {
              const [h, m] = origAct.horaInicio.split(':').map(Number);
              mins = h * 60 + m;
            } else {
              mins = 0; // Medianoche si no hay nada
            }
          }
          return { ...f, mins };
        }).sort((a, b) => a.mins - b.mins);

        // Agrupar en clusters (gap > 30 min)
        const clusters = [];
        if (archivosConHora.length > 0) {
          let currentCluster = [archivosConHora[0]];
          for (let i = 1; i < archivosConHora.length; i++) {
            const current = archivosConHora[i];
            const prev = archivosConHora[i - 1];
            if (current.mins - prev.mins > 30) {
              clusters.push(currentCluster);
              currentCluster = [current];
            } else {
              currentCluster.push(current);
            }
          }
          clusters.push(currentCluster);
        }

        // Crear actividades para cada cluster
        for (let i = 0; i < clusters.length; i++) {
          const cluster = clusters[i];
          const first = cluster[0];
          const last = cluster[cluster.length - 1];

          const formatTime = (m) => {
            const hh = Math.floor(m / 60).toString().padStart(2, '0');
            const mm = (m % 60).toString().padStart(2, '0');
            return `${hh}:${mm}`;
          };

          const insertAct = await dbQuery.run(
            `INSERT INTO actividades (viajePrevistoId, itinerarioId, tipoActividadId, nombre, descripcion, horaInicio, horaFin, fechaCreacion)
             VALUES (?, ?, (SELECT id FROM TiposActividad LIMIT 1), ?, 'Cluster detectado por hora', ?, ?, datetime('now'))`,
            [viajeId, maestroId, `Bloque Actividad ${i + 1}`, formatTime(first.mins), formatTime(last.mins)]
          );
          const nuevaActId = insertAct.lastID;
          actividadesCreadas++;

          const clusterFileIds = cluster.map(f => f.id);

          const nombresEnMaestro = new Set();
          // FIX: Join con actividades porque archivos no tiene itinerarioId
          const actualesMaestro = await dbQuery.all(
            'SELECT a.nombreArchivo FROM archivos a INNER JOIN actividades act ON a.actividadId = act.id WHERE act.itinerarioId = ?',
            [maestroId]
          );
          actualesMaestro.forEach(a => nombresEnMaestro.add(a.nombreArchivo));

          for (const f of cluster) {
            if (nombresEnMaestro.has(f.nombreArchivo)) {
              archivosOmitidos.push(f.nombreArchivo);
              continue;
            }
            await dbQuery.run('UPDATE archivos SET actividadId = ? WHERE id = ?', [nuevaActId, f.id]);
            nombresEnMaestro.add(f.nombreArchivo);
          }
        }
      }

      // 5. Limpieza final para esta fecha
      // Borrar las actividades originales
      await dbQuery.run(`DELETE FROM actividades WHERE id IN (${actPlaceholders})`, actIds);

      // Borrar itinerarios secundarios
      const deletePlaceholders = secundariosIds.map(() => '?').join(',');
      await dbQuery.run(
        `DELETE FROM ItinerarioGeneral WHERE id IN (${deletePlaceholders})`,
        secundariosIds
      );

      itinerariosProcesados += secundariosIds.length;
    }

    await dbQuery.run('COMMIT');
    console.log(`✅ Unificación finalizada. Itinerarios eliminados: ${itinerariosProcesados}, Actividades nuevas: ${actividadesCreadas}`);
    res.json({
      success: true,
      itinerariosEliminados: itinerariosProcesados,
      actividadesCreadas: actividadesCreadas,
      archivosOmitidosCount: archivosOmitidos.length,
      listaOmitidos: archivosOmitidos
    });

  } catch (error) {
    console.error('❌ Error en unificar-itinerarios:', error);
    await dbQuery.run('ROLLBACK');
    res.status(500).json({ error: error.message });
  }
});


// ----------------------------------------
// RUTAS PARA ItinerarioGeneral
// ----------------------------------------

// 1️⃣ GET todos los itinerarios (o filtrar por viajePrevistoId)
//    - Si pasas ?viajePrevistoId=123, devuelve sólo los de ese viaje

console.log('Registrando rutas de itinerarios...');
app.get('/itinerarios', async (req, res) => {
  const { viajePrevistoId } = req.query;

  // Ordenación: 1) fecha ASC, 2) hora mínima real de actividades ASC.
  const sqlConViaje = `
    SELECT ig.*,
      (SELECT CASE WHEN a.tipo = 'video' THEN a.urlPoster ELSE a.rutaArchivo END FROM archivos a 
       JOIN actividades act ON a.actividadId = act.id 
       WHERE (a.tipo IN ('foto','imagen') OR (a.tipo = 'video' AND IFNULL(a.urlPoster, '') <> '')) AND act.itinerarioId = ig.id
       ORDER BY (a.tipo = 'video') ASC, a.id ASC LIMIT 1) AS foto_fallback,
      (SELECT act.rutaMapaCompleto FROM actividades act 
       WHERE act.itinerarioId = ig.id AND act.rutaMapaCompleto IS NOT NULL AND act.rutaMapaCompleto != '' 
       LIMIT 1) AS mapa_fallback,
      (SELECT COUNT(a.id) FROM archivos a 
       JOIN actividades act ON a.actividadId = act.id 
       WHERE a.tipo IN ('foto','imagen') AND act.itinerarioId = ig.id) AS total_fotos,
      (SELECT COUNT(a.id) FROM archivos a 
       JOIN actividades act ON a.actividadId = act.id 
       WHERE a.tipo = 'video' AND act.itinerarioId = ig.id) AS total_videos,
      (SELECT COUNT(act.id) FROM actividades act 
       WHERE act.itinerarioId = ig.id) AS total_actividades,
      (SELECT COALESCE(SUM(act.distanciaKm), 0) FROM actividades act WHERE act.itinerarioId = ig.id) AS total_km_raw,
      (SELECT COALESCE(SUM(act.duracionSegundos), 0) FROM actividades act WHERE act.itinerarioId = ig.id) AS total_segundos_raw,
      (SELECT COALESCE(SUM(act.pasosEstimados), 0) FROM actividades act WHERE act.itinerarioId = ig.id) AS total_pasos_raw
    FROM ItinerarioGeneral ig
    LEFT JOIN (
      SELECT
        itinerarioId,
        MIN(printf('%02d%02d',
          CAST(substr(horaInicio, 1, instr(horaInicio, ':') - 1) AS INTEGER),
          CAST(substr(horaInicio, instr(horaInicio, ':') + 1, 2) AS INTEGER)
        )) AS hora_min_norm
      FROM actividades
      WHERE horaInicio NOT IN ('00:00', '23:59')
        AND horaInicio IS NOT NULL
        AND horaInicio != ''
      GROUP BY itinerarioId
    ) act ON act.itinerarioId = ig.id
    WHERE ig.viajePrevistoId = ?
    ORDER BY
      substr(ig.fechaInicio, 1, 10) ASC,
      COALESCE(act.hora_min_norm, 'zzzz') ASC
  `;

  const sqlSinViaje = `
    SELECT ig.*,
      (SELECT CASE WHEN a.tipo = 'video' THEN a.urlPoster ELSE a.rutaArchivo END FROM archivos a 
       JOIN actividades act ON a.actividadId = act.id 
       WHERE (a.tipo IN ('foto','imagen') OR (a.tipo = 'video' AND IFNULL(a.urlPoster, '') <> '')) AND act.itinerarioId = ig.id
       ORDER BY (a.tipo = 'video') ASC, a.id ASC LIMIT 1) AS foto_fallback,
      (SELECT act.rutaMapaCompleto FROM actividades act 
       WHERE act.itinerarioId = ig.id AND act.rutaMapaCompleto IS NOT NULL AND act.rutaMapaCompleto != '' 
       LIMIT 1) AS mapa_fallback,
      (SELECT COUNT(a.id) FROM archivos a 
       JOIN actividades act ON a.actividadId = act.id 
       WHERE a.tipo IN ('foto','imagen') AND act.itinerarioId = ig.id) AS total_fotos,
      (SELECT COUNT(a.id) FROM archivos a 
       JOIN actividades act ON a.actividadId = act.id 
       WHERE a.tipo = 'video' AND act.itinerarioId = ig.id) AS total_videos,
      (SELECT COUNT(act.id) FROM actividades act 
       WHERE act.itinerarioId = ig.id) AS total_actividades,
      (SELECT COALESCE(SUM(act.distanciaKm), 0) FROM actividades act WHERE act.itinerarioId = ig.id) AS total_km_raw,
      (SELECT COALESCE(SUM(act.duracionSegundos), 0) FROM actividades act WHERE act.itinerarioId = ig.id) AS total_segundos_raw,
      (SELECT COALESCE(SUM(act.pasosEstimados), 0) FROM actividades act WHERE act.itinerarioId = ig.id) AS total_pasos_raw
    FROM ItinerarioGeneral ig
    LEFT JOIN (
      SELECT
        itinerarioId,
        MIN(printf('%02d%02d',
          CAST(substr(horaInicio, 1, instr(horaInicio, ':') - 1) AS INTEGER),
          CAST(substr(horaInicio, instr(horaInicio, ':') + 1, 2) AS INTEGER)
        )) AS hora_min_norm
      FROM actividades
      WHERE horaInicio NOT IN ('00:00', '23:59')
        AND horaInicio IS NOT NULL
        AND horaInicio != ''
      GROUP BY itinerarioId
    ) act ON act.itinerarioId = ig.id
    ORDER BY
      substr(ig.fechaInicio, 1, 10) ASC,
      COALESCE(act.hora_min_norm, 'zzzz') ASC
  `;

  const sql = viajePrevistoId ? sqlConViaje : sqlSinViaje;
  const params = viajePrevistoId ? [viajePrevistoId] : [];

  try {
    const rows = await dbQuery.all(sql, params);
    const baseUrl = `${req.protocol}://${req.get('host')}`;

    const procesados = await Promise.all(rows.map(async (it) => {
      let stats = null;
      try {
        stats = await calcularEstadisticasItinerario(it.id);
      } catch (e) {
        console.warn(`Error stats itinerario ${it.id}:`, e.message);
      }

      const fotoUrl = it.foto_fallback ? `${baseUrl}/uploads/${String(it.foto_fallback).replace(/^uploads[\\\/]/, '')}` : null;
      const mapaUrl = it.mapa_fallback ? `${baseUrl}/uploads/${it.mapa_fallback}` : null;
      const imagenUrl = fotoUrl || mapaUrl;

      const totalKm = (stats && stats.totalKm > 0) ? stats.totalKm : (it.total_km_raw || 0);
      const totalPasos = (stats && stats.totalPasosCaminando > 0) ? stats.totalPasosCaminando : 0;
      const totalSegundosCaminando = (stats && stats.totalSegundosCaminando > 0) ? stats.totalSegundosCaminando : 0;
      const totalSegundos = (stats && stats.totalSegundos > 0) ? stats.totalSegundos : (it.total_segundos_raw || 0);

      const modoPrincipal = (stats && stats.modoPrincipal)
        ? stats.modoPrincipal
        : ((stats && stats.desgloseTransporte && stats.desgloseTransporte.length > 0)
            ? {
                tipo: stats.desgloseTransporte[0].tipo,
                nombre: stats.desgloseTransporte[0].nombre,
                icono: stats.desgloseTransporte[0].icono,
                emoji: stats.desgloseTransporte[0].emoji,
                esCaminar: MODE_META[stats.desgloseTransporte[0].tipo]?.esCaminar ?? (stats.desgloseTransporte[0].tipo === 'walking')
              }
            : { tipo: 'walking', nombre: 'A pie', icono: 'fa-solid fa-person-walking', emoji: '🚶', esCaminar: true });

      return {
        ...it,
        imagen_url: imagenUrl,
        foto_fallback_url: fotoUrl,
        mapa_url: mapaUrl,
        audio_url: it.audio ? `${baseUrl}/uploads/${it.audio}` : null,
        total_km: totalKm,
        total_pasos: totalPasos,
        total_pasos_caminando: totalPasos,
        total_segundos: totalSegundos,
        total_segundos_caminando: totalSegundosCaminando,
        total_km_caminando: (stats && stats.totalKmCaminando > 0) ? stats.totalKmCaminando : 0,
        modo_principal: modoPrincipal,
        desglose_transporte: stats ? stats.desgloseTransporte : [],
        desglose_actividades: stats ? stats.desgloseActividades : []
      };
    }));

    res.json(procesados);
  } catch (err) {
    console.error('❌ Error al obtener itinerarios:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// 2️⃣ GET un itinerario por ID
app.get('/itinerarios/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const sql = `
      SELECT ig.*,
        (SELECT CASE WHEN a.tipo = 'video' THEN a.urlPoster ELSE a.rutaArchivo END FROM archivos a 
         JOIN actividades act ON a.actividadId = act.id 
         WHERE (a.tipo IN ('foto','imagen') OR (a.tipo = 'video' AND IFNULL(a.urlPoster, '') <> '')) AND act.itinerarioId = ig.id
         ORDER BY (a.tipo = 'video') ASC, a.id ASC LIMIT 1) AS foto_fallback,
        (SELECT act.rutaMapaCompleto FROM actividades act 
         WHERE act.itinerarioId = ig.id AND act.rutaMapaCompleto IS NOT NULL AND act.rutaMapaCompleto != '' 
         LIMIT 1) AS mapa_fallback,
        (SELECT COUNT(a.id) FROM archivos a 
         JOIN actividades act ON a.actividadId = act.id 
         WHERE a.tipo IN ('foto','imagen') AND act.itinerarioId = ig.id) AS total_fotos,
        (SELECT COUNT(a.id) FROM archivos a 
         JOIN actividades act ON a.actividadId = act.id 
         WHERE a.tipo = 'video' AND act.itinerarioId = ig.id) AS total_videos,
        (SELECT COUNT(act.id) FROM actividades act 
         WHERE act.itinerarioId = ig.id) AS total_actividades,
        (SELECT COALESCE(SUM(act.distanciaKm), 0) FROM actividades act WHERE act.itinerarioId = ig.id) AS total_km_raw,
        (SELECT COALESCE(SUM(act.duracionSegundos), 0) FROM actividades act WHERE act.itinerarioId = ig.id) AS total_segundos_raw,
        (SELECT COALESCE(SUM(act.pasosEstimados), 0) FROM actividades act WHERE act.itinerarioId = ig.id) AS total_pasos_raw
      FROM ItinerarioGeneral ig
      WHERE ig.id = ?
    `;
    const row = await dbQuery.get(sql, [id]);
    if (!row) {
      return res.status(404).json({ error: 'Itinerario no encontrado' });
    }

    let stats = null;
    try {
      stats = await calcularEstadisticasItinerario(row.id);
    } catch (e) {
      console.warn(`Error stats itinerario ${row.id}:`, e.message);
    }

    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const fotoUrl = row.foto_fallback ? `${baseUrl}/uploads/${String(row.foto_fallback).replace(/^uploads[\\\/]/, '')}` : null;
    const mapaUrl = row.mapa_fallback ? `${baseUrl}/uploads/${row.mapa_fallback}` : null;
    const imagenUrl = fotoUrl || mapaUrl;

    const totalKm = (stats && stats.totalKm > 0) ? stats.totalKm : (row.total_km_raw || 0);
    const totalPasos = (stats && stats.totalPasosCaminando > 0) ? stats.totalPasosCaminando : 0;
    const totalSegundosCaminando = (stats && stats.totalSegundosCaminando > 0) ? stats.totalSegundosCaminando : 0;
    const totalSegundos = (stats && stats.totalSegundos > 0) ? stats.totalSegundos : (row.total_segundos_raw || 0);

    const modoPrincipal = (stats && stats.modoPrincipal)
      ? stats.modoPrincipal
      : ((stats && stats.desgloseTransporte && stats.desgloseTransporte.length > 0)
          ? {
              tipo: stats.desgloseTransporte[0].tipo,
              nombre: stats.desgloseTransporte[0].nombre,
              icono: stats.desgloseTransporte[0].icono,
              emoji: stats.desgloseTransporte[0].emoji,
              esCaminar: MODE_META[stats.desgloseTransporte[0].tipo]?.esCaminar ?? (stats.desgloseTransporte[0].tipo === 'walking')
            }
          : { tipo: 'walking', nombre: 'A pie', icono: 'fa-solid fa-person-walking', emoji: '🚶', esCaminar: true });

    res.json({
      ...row,
      imagen_url: imagenUrl,
      foto_fallback_url: fotoUrl,
      mapa_url: mapaUrl,
      audio_url: row.audio ? `${baseUrl}/uploads/${row.audio}` : null,
      total_km: totalKm,
      total_pasos: totalPasos,
      total_pasos_caminando: totalPasos,
      total_segundos: totalSegundos,
      total_segundos_caminando: totalSegundosCaminando,
      total_km_caminando: (stats && stats.totalKmCaminando > 0) ? stats.totalKmCaminando : 0,
      modo_principal: modoPrincipal,
      desglose_transporte: stats ? stats.desgloseTransporte : [],
      desglose_actividades: stats ? stats.desgloseActividades : []
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3️⃣ POST crear un nuevo itinerario
app.post('/itinerarios', upload.fields([{ name: 'audio', maxCount: 1 }]), (req, res) => {
  console.log('📥 [POST /itinerarios] Datos recibidos:', req.body);
  console.log('📦 Archivos:', req.files);

  const {
    viajePrevistoId,
    fechaInicio,
    horaInicio,
    fechaFin,
    horaFin,
    duracionDias,
    destinosPorDia,
    descripcionGeneral,
    climaGeneral,
    tipoDeViaje
  } = req.body;

  const audio = req.files?.audio ? req.files.audio[0].filename : (req.body.audio || null);

  // Validación básica y valores por defecto para campos NOT NULL
  if (!viajePrevistoId || !fechaInicio || !fechaFin) {
    console.error('⚠️ [POST /itinerarios] Faltan campos obligatorios');
    return res.status(400).json({ error: 'viajePrevistoId, fechaInicio y fechaFin son obligatorios' });
  }

  const sql = `INSERT INTO ItinerarioGeneral 
    (viajePrevistoId, fechaInicio, horaInicio, fechaFin, horaFin, duracionDias, destinosPorDia, descripcionGeneral, climaGeneral, tipoDeViaje, audio) 
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

  // Corregido: solo stringify si NO es ya un string
  const destinosJSON = (typeof destinosPorDia === 'string') ? destinosPorDia : JSON.stringify(destinosPorDia || '');

  db.run(
    sql,
    [
      viajePrevistoId,
      fechaInicio,
      horaInicio || '',
      fechaFin,
      horaFin || '',
      duracionDias || 0,
      destinosJSON,
      descripcionGeneral || '',
      climaGeneral || '',
      tipoDeViaje || 'urbana',
      audio
    ],
    function (err) {
      if (err) {
        console.error('❌ [POST /itinerarios] Error SQLite:', err.message);
        return res.status(500).json({ error: err.message });
      }
      console.log(`✅ [POST /itinerarios] Creado ID: ${this.lastID}`);
      res.status(201).json({ id: this.lastID, audio });
    }
  );
});

// 4️⃣ PUT actualizar un itinerario existente
app.put('/itinerarios/:id', upload.fields([{ name: 'audio', maxCount: 1 }]), (req, res) => {
  const { id } = req.params;
  console.log(`📥 [PUT /itinerarios/${id}] Procesando actualización...`);
  console.log('📦 Body:', req.body);
  console.log('📦 Files:', req.files);

  db.get('SELECT * FROM ItinerarioGeneral WHERE id = ?', [id], (err, existing) => {
    if (err) {
      console.error(`❌ [PUT /itinerarios/${id}] Error consultando existente:`, err.message);
      return res.status(500).json({ error: err.message });
    }
    if (!existing) {
      return res.status(404).json({ error: 'Itinerario no encontrado para actualizar' });
    }

    const {
      viajePrevistoId,
      fechaInicio,
      horaInicio,
      fechaFin,
      horaFin,
      duracionDias,
      destinosPorDia,
      descripcionGeneral,
      climaGeneral,
      tipoDeViaje,
      audio_actual
    } = req.body;

    let audio = existing.audio;
    if (audio_actual !== undefined) {
      audio = audio_actual || null;
    } else if (req.body.audio !== undefined) {
      audio = req.body.audio || null;
    }
    if (req.files?.audio) {
      audio = req.files.audio[0].filename;
    }

    const finalViajePrevistoId = viajePrevistoId !== undefined ? Number(viajePrevistoId) : existing.viajePrevistoId;
    const finalFechaInicio = fechaInicio !== undefined ? fechaInicio : existing.fechaInicio;
    const finalHoraInicio = horaInicio !== undefined ? (horaInicio || '') : (existing.horaInicio || '');
    const finalFechaFin = fechaFin !== undefined ? fechaFin : existing.fechaFin;
    const finalHoraFin = horaFin !== undefined ? (horaFin || '') : (existing.horaFin || '');
    const finalDuracionDias = duracionDias !== undefined ? Number(duracionDias) : (existing.duracionDias || 1);
    const finalDestinos = destinosPorDia !== undefined ? ((typeof destinosPorDia === 'string') ? destinosPorDia : JSON.stringify(destinosPorDia || '')) : existing.destinosPorDia;
    const finalDesc = descripcionGeneral !== undefined ? (descripcionGeneral || '') : (existing.descripcionGeneral || '');
    const finalClima = climaGeneral !== undefined ? (climaGeneral || '') : (existing.climaGeneral || '');
    const finalTipo = tipoDeViaje !== undefined ? (tipoDeViaje || 'urbana') : (existing.tipoDeViaje || 'urbana');

    const sql = `UPDATE ItinerarioGeneral SET
      viajePrevistoId = ?,
      fechaInicio = ?,
      horaInicio = ?,
      fechaFin = ?,
      horaFin = ?,
      duracionDias = ?,
      destinosPorDia = ?,
      descripcionGeneral = ?,
      climaGeneral = ?,
      tipoDeViaje = ?,
      audio = ?
      WHERE id = ?`;

    const params = [
      finalViajePrevistoId,
      finalFechaInicio,
      finalHoraInicio,
      finalFechaFin,
      finalHoraFin,
      finalDuracionDias,
      finalDestinos,
      finalDesc,
      finalClima,
      finalTipo,
      audio,
      id
    ];

    db.run(sql, params, function (updateErr) {
      if (updateErr) {
        console.error(`❌ [PUT /itinerarios/${id}] Error SQLite:`, updateErr.message);
        return res.status(500).json({ error: updateErr.message });
      }

      console.log(`✅ [PUT /itinerarios/${id}] Cambios realizados: ${this.changes}`);
      res.json({ changes: this.changes, audio });
    });
  });
});

// 5️⃣ DELETE eliminar un itinerario
app.delete('/itinerarios/:id', async (req, res) => {
  const id = req.params.id;
  try {
    console.log(`🗑️ Eliminando itinerario ${id} integralmente...`);

    // 1. Obtener actividades de este itinerario para poder limpiar sus carpetas físicas
    const actividades = await dbQuery.all('SELECT id, viajePrevistoId FROM actividades WHERE itinerarioId = ?', [id]);

    // 2. Limpieza de Sistema de Archivos
    // Borramos las carpetas específicas de cada actividad dentro de este itinerario
    for (const act of actividades) {
      const actividadFolder = path.join(uploadsPath, act.viajePrevistoId.toString(), act.id.toString());
      if (fs.existsSync(actividadFolder)) {
        try {
          fs.rmSync(actividadFolder, { recursive: true, force: true });
          console.log(`  📂 Carpeta de actividad eliminada: ${actividadFolder}`);
        } catch (e) { console.warn(`  ⚠️ No se pudo eliminar carpeta actividad ${act.id}:`, e.message); }
      }
    }

    // 3. Borrado en BD
    // Gracias al PRAGMA foreign_keys = ON, esto borrará:
    // actividades -> archivos -> archivos_asociados
    const result = await dbQuery.run('DELETE FROM ItinerarioGeneral WHERE id = ?', [id]);

    res.json({
      success: true,
      mensaje: `Itinerario ${id} y todas sus actividades/archivos eliminados correctamente`,
      cambios: result.changes
    });
  } catch (error) {
    console.error(`❌ Error eliminando itinerario ${id}:`, error.message);
    res.status(500).json({ error: error.message });
  }
});


// ----------------------------------------
// RUTAS PARA TiposActividad
// ----------------------------------------

console.log('Registrando rutas de tipos de actividad...');

// GET todos los tipos de actividad
app.get('/tipos-actividad', (req, res) => {
  db.all('SELECT * FROM TiposActividad', [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// GET para obtener un tipo por ID
app.get('/tipos-actividad/:id', (req, res) => {
  const { id } = req.params;
  db.get('SELECT * FROM TiposActividad WHERE id = ?', [id], (err, row) => {
    if (err) {
      return res.status(500).json({ error: err.message });
    }
    if (!row) {
      return res.status(404).json({ error: 'Tipo de actividad no encontrado' });
    }
    res.json(row);
  });
});

// POST nuevo tipo de actividad
app.post('/tipos-actividad', (req, res) => {
  const { nombre, descripcion } = req.body;

  if (!nombre) {
    return res.status(400).json({ error: 'El campo nombre es obligatorio' });
  }

  db.run(
    'INSERT INTO TiposActividad (nombre, descripcion) VALUES (?, ?)',
    [nombre, descripcion || null], // Acepta null si no viene descripción
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      res.status(201).json({
        id: this.lastID,
        message: 'Tipo de actividad creado exitosamente'
      });
    }
  );
});

// PUT actualizar tipo de actividad
app.put('/tipos-actividad/:id', (req, res) => {
  const { id } = req.params;
  const { nombre, descripcion } = req.body;

  if (!nombre) {
    return res.status(400).json({ error: 'El campo nombre es obligatorio' });
  }

  db.run(
    'UPDATE TiposActividad SET nombre = ?, descripcion = ? WHERE id = ?',
    [nombre, descripcion || null, id],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      if (this.changes === 0) {
        return res.status(404).json({ error: 'Tipo de actividad no encontrado' });
      }
      res.json({
        changes: this.changes,
        message: 'Tipo de actividad actualizado exitosamente'
      });
    }
  );
});

// DELETE eliminar tipo de actividad
app.delete('/tipos-actividad/:id', (req, res) => {
  const { id } = req.params;

  db.run(
    'DELETE FROM TiposActividad WHERE id = ?',
    [id],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      if (this.changes === 0) {
        return res.status(404).json({ error: 'Tipo de actividad no encontrado' });
      }
      res.json({
        changes: this.changes,
        message: 'Tipo de actividad eliminado exitosamente'
      });
    }
  );
});

// ----------------------------------------
// RUTAS MEJORADAS PARA ActividadesDisponibles
// ----------------------------------------

console.log('Registrando rutas de actividades disponibles...');

// GET todas las actividades (con filtro opcional) + validación
app.get('/actividades-disponibles', (req, res) => {
  const { tipoActividadId } = req.query;

  // Validación tipoActividadId (si se envía)
  if (tipoActividadId && isNaN(Number(tipoActividadId))) {
    return res.status(400).json({ error: "tipoActividadId debe ser un número" });
  }

  const sql = tipoActividadId
    ? 'SELECT * FROM ActividadesDisponibles WHERE tipoActividadId = ?'
    : 'SELECT * FROM ActividadesDisponibles';
  const params = tipoActividadId ? [Number(tipoActividadId)] : [];

  db.all(sql, params, (err, rows) => {
    if (err) return res.status(500).json({
      error: "Error al obtener actividades",
      detalles: err.message
    });
    res.json(rows);
  });
});

// GET actividad por ID + manejo de 404
app.get('/actividades-disponibles/:id', (req, res) => {
  const { id } = req.params;

  if (isNaN(Number(id))) {
    return res.status(400).json({ error: "ID debe ser un número" });
  }

  db.get('SELECT * FROM ActividadesDisponibles WHERE id = ?', [id], (err, row) => {
    if (err) return res.status(500).json({
      error: "Error al buscar la actividad",
      detalles: err.message
    });
    if (!row) return res.status(404).json({ error: "Actividad no encontrada" });
    res.json(row);
  });
});

// POST nueva actividad + validación de campos
app.post('/actividades-disponibles', (req, res) => {
  const { tipoActividadId, descripcion } = req.body;

  // Validaciones
  if (!tipoActividadId || !descripcion) {
    return res.status(400).json({
      error: "Campos incompletos",
      requeridos: { tipoActividadId: "number", descripcion: "string" }
    });
  }

  db.run(
    'INSERT INTO ActividadesDisponibles (tipoActividadId, descripcion) VALUES (?, ?)',
    [tipoActividadId, descripcion],
    function (err) {
      if (err) return res.status(500).json({
        error: "Error al crear actividad",
        detalles: err.message
      });
      res.status(201).json({
        id: this.lastID,
        message: "Actividad creada exitosamente"
      });
    }
  );
});

// PUT actualizar actividad + validaciones
app.put('/actividades-disponibles/:id', (req, res) => {
  const { id } = req.params;
  const { tipoActividadId, descripcion } = req.body;

  if (isNaN(Number(id))) {
    return res.status(400).json({ error: "ID inválido" });
  }
  if (!tipoActividadId && !descripcion) {
    return res.status(400).json({ error: "Se requiere al menos un campo para actualizar" });
  }

  db.run(
    'UPDATE ActividadesDisponibles SET tipoActividadId = COALESCE(?, tipoActividadId), descripcion = COALESCE(?, descripcion) WHERE id = ?',
    [tipoActividadId, descripcion, id],
    function (err) {
      if (err) return res.status(500).json({
        error: "Error al actualizar actividad",
        detalles: err.message
      });
      if (this.changes === 0) {
        return res.status(404).json({ error: "Actividad no encontrada" });
      }
      res.json({
        updatedId: id,
        changes: this.changes
      });
    }
  );
});

// DELETE actividad + validación
app.delete('/actividades-disponibles/:id', (req, res) => {
  const { id } = req.params;

  if (isNaN(Number(id))) {
    return res.status(400).json({ error: "ID debe ser un número" });
  }

  db.run('DELETE FROM ActividadesDisponibles WHERE id = ?', [id], function (err) {
    if (err) return res.status(500).json({
      error: "Error al eliminar actividad",
      detalles: err.message
    });
    if (this.changes === 0) {
      return res.status(404).json({ error: "Actividad no encontrada" });
    }
    res.json({
      deletedId: id,
      message: "Actividad eliminada exitosamente"
    });
  });
});

// ----------------------------------------
// RUTAS PARA ActividadesPorItinerario
// ----------------------------------------

console.log('Registrando rutas de actividades por itinerario...');

// GET actividades de un itinerario o de un viaje
app.get('/actividades', (req, res) => {
  const { viajePrevistoId, itinerarioId } = req.query;
  let sql = `
    SELECT act.*,
      ta.nombre AS tipoActividadNombre,
      (SELECT CASE WHEN a.tipo = 'video' THEN a.urlPoster ELSE a.rutaArchivo END FROM archivos a 
       WHERE (a.tipo IN ('foto','imagen') OR (a.tipo = 'video' AND IFNULL(a.urlPoster, '') <> '')) AND a.actividadId = act.id
       ORDER BY (a.tipo = 'video') ASC, a.id ASC LIMIT 1) AS foto_fallback,
      (SELECT COUNT(a.id) FROM archivos a 
       WHERE a.tipo IN ('foto','imagen') AND a.actividadId = act.id) AS total_fotos,
      (SELECT COUNT(a.id) FROM archivos a 
       WHERE a.tipo = 'video' AND a.actividadId = act.id) AS total_videos,
      (SELECT COUNT(a.id) FROM archivos a 
       WHERE a.actividadId = act.id) AS total_archivos
    FROM actividades act
    LEFT JOIN TiposActividad ta ON act.tipoActividadId = ta.id
  `;
  let params = [];

  if (itinerarioId) {
    sql += ' WHERE act.itinerarioId = ?';
    params.push(itinerarioId);
  } else if (viajePrevistoId) {
    sql += ' WHERE act.viajePrevistoId = ?';
    params.push(viajePrevistoId);
  }

  sql += ' ORDER BY act.id ASC';

  db.all(sql, params, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const procesados = (rows || []).map(act => {
      const fotoUrl = act.foto_fallback ? `${baseUrl}/uploads/${String(act.foto_fallback).replace(/^uploads[\\\/]/, '')}` : null;
      const mapaUrl = (act.rutaMapaCompleto && act.rutaMapaCompleto !== '') ? `${baseUrl}/uploads/${act.rutaMapaCompleto}` : null;
      return {
        ...act,
        imagen_url: fotoUrl || mapaUrl,
        foto_fallback_url: fotoUrl,
        mapa_url: mapaUrl
      };
    });
    res.json(procesados);
  });
});


// POST nueva actividad
app.post('/actividades', (req, res) => {
  const {
    viajePrevistoId,
    itinerarioId,
    tipoActividadId,
    actividadDisponibleId,
    nombre,
    descripcion,
    horaInicio,
    horaFin
  } = req.body;

  db.run(
    `INSERT INTO actividades 
    (viajePrevistoId, itinerarioId, tipoActividadId, actividadDisponibleId, nombre, descripcion, horaInicio, horaFin)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [viajePrevistoId, itinerarioId, tipoActividadId, actividadDisponibleId || null, nombre || null, descripcion || null, horaInicio, horaFin],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      res.status(201).json({ id: this.lastID });
    }
  );
});

// ============================================
// ✨ NUEVO: GET actividad individual por ID
// ============================================
app.get('/actividades/:id', (req, res) => {
  const { id } = req.params;

  console.log(`🔍 Obteniendo actividad ID: ${id}`);

  db.get('SELECT * FROM actividades WHERE id = ?', [id], (err, row) => {
    if (err) {
      console.error('❌ Error obteniendo actividad:', err.message);
      return res.status(500).json({ error: err.message });
    }

    if (!row) {
      console.warn('⚠️ Actividad no encontrada:', id);
      return res.status(404).json({ error: 'Actividad no encontrada' });
    }

    console.log('✅ Actividad encontrada:', row.nombre || row.id);
    res.json(row);
  });
});

// ============================================
// ✨ NUEVO: PUT actualizar actividad
// ============================================
app.put('/actividades/:id', (req, res) => {
  const { id } = req.params;
  const {
    viajePrevistoId,
    itinerarioId,
    tipoActividadId,
    actividadDisponibleId,
    nombre,
    descripcion,
    horaInicio,
    horaFin
  } = req.body;

  console.log(`🔄 Actualizando actividad ${id}:`, req.body);

  // Construir query dinámica solo con los campos proporcionados
  const campos = [];
  const valores = [];

  if (viajePrevistoId !== undefined) {
    campos.push('viajePrevistoId = ?');
    valores.push(viajePrevistoId);
  }
  if (itinerarioId !== undefined) {
    campos.push('itinerarioId = ?');
    valores.push(itinerarioId);
  }
  if (tipoActividadId !== undefined) {
    campos.push('tipoActividadId = ?');
    valores.push(tipoActividadId);
  }
  if (actividadDisponibleId !== undefined) {
    campos.push('actividadDisponibleId = ?');
    valores.push(actividadDisponibleId);
  }
  if (nombre !== undefined) {
    campos.push('nombre = ?');
    valores.push(nombre);
  }
  if (descripcion !== undefined) {
    campos.push('descripcion = ?');
    valores.push(descripcion);
  }
  if (horaInicio !== undefined) {
    campos.push('horaInicio = ?');
    valores.push(horaInicio);
  }
  if (horaFin !== undefined) {
    campos.push('horaFin = ?');
    valores.push(horaFin);
  }

  // Actualizar fechaActualizacion
  campos.push("fechaActualizacion = datetime('now')");

  if (campos.length === 1) { // Solo fechaActualizacion
    return res.status(400).json({ error: 'No se proporcionaron campos para actualizar' });
  }

  // Agregar ID al final para el WHERE
  valores.push(id);

  const sql = `UPDATE actividades SET ${campos.join(', ')} WHERE id = ?`;

  console.log('📝 SQL:', sql);
  console.log('📝 Valores:', valores);

  db.run(sql, valores, function (err) {
    if (err) {
      console.error('❌ Error actualizando actividad:', err.message);
      return res.status(500).json({ error: err.message });
    }

    if (this.changes === 0) {
      console.warn('⚠️ No se encontró la actividad con ID:', id);
      return res.status(404).json({ error: 'Actividad no encontrada' });
    }

    console.log(`✅ Actividad ${id} actualizada correctamente (${this.changes} cambio(s))`);

    // Devolver la actividad actualizada
    db.get('SELECT * FROM actividades WHERE id = ?', [id], (err, row) => {
      if (err) {
        console.error('❌ Error obteniendo actividad actualizada:', err.message);
        return res.status(500).json({ error: err.message });
      }

      res.json({
        changes: this.changes,
        actividad: row
      });
    });
  });
});

console.log('✅ Endpoints GET /actividades/:id y PUT /actividades/:id registrados correctamente');

// Sincronizar distancia canónica detectada desde GPX (reloj / trazado real) y recalcular viaje
app.put(['/actividades/:id/sincronizar-distancia-canonico', '/api/actividades/:id/sincronizar-distancia-canonico'], async (req, res) => {
  const actId = parseInt(req.params.id, 10);
  const { distanciaKm, distanciaMetros, duracionSegundos } = req.body;
  if (isNaN(actId) || distanciaKm === undefined || distanciaKm === null) {
    return res.status(400).json({ error: 'Parámetros inválidos' });
  }

  try {
    const act = await dbQuery.get('SELECT * FROM actividades WHERE id = ?', [actId]);
    if (!act) return res.status(404).json({ error: 'Actividad no encontrada' });

    const distKmNum = parseFloat(Number(distanciaKm).toFixed(2));
    const distMetrosNum = parseInt(distanciaMetros, 10) || Math.round(distKmNum * 1000);
    const durSecs = parseInt(duracionSegundos, 10) || act.duracionSegundos || 0;
    const velMedia = durSecs > 0 ? parseFloat((distKmNum / (durSecs / 3600)).toFixed(2)) : act.velocidadMediaKmh;

    let nuevaDesc = act.descripcion || '';
    if (nuevaDesc.includes('Distancia:')) {
      nuevaDesc = nuevaDesc.replace(/Distancia:\s*[\d\.]+\s*km/i, `Distancia: ${distKmNum} km`);
      if (velMedia > 0) {
        nuevaDesc = nuevaDesc.replace(/Velocidad media:\s*[\d\.]+\s*km\/h/i, `Velocidad media: ${velMedia} km/h`);
      }
    }

    await dbQuery.run(`
      UPDATE actividades 
      SET distanciaKm = ?, distanciaMetros = ?, velocidadMediaKmh = ?, descripcion = ?
      WHERE id = ?
    `, [distKmNum, distMetrosNum, velMedia, nuevaDesc, actId]);

    // Actualizar nombre y descripción del viaje si contiene la distancia antigua
    if (act.viajePrevistoId) {
      const viaje = await dbQuery.get('SELECT * FROM viajes WHERE id = ?', [act.viajePrevistoId]);
      if (viaje && viaje.nombre) {
        const nuevoNombre = viaje.nombre.replace(/-\s*[\d\.]+\s*km$/i, `- ${distKmNum} km`);
        const nuevaDescViaje = (viaje.descripcion || '').replace(/-\s*[\d\.]+\s*km\s*-/i, `- ${distKmNum} km -`);
        await dbQuery.run('UPDATE viajes SET nombre = ?, descripcion = ? WHERE id = ?', [nuevoNombre, nuevaDescViaje, act.viajePrevistoId]);
      }

      // Actualizar descripción de itinerario si corresponde
      if (act.itinerarioId) {
        const iti = await dbQuery.get('SELECT * FROM ItinerarioGeneral WHERE id = ?', [act.itinerarioId]);
        if (iti && iti.descripcionGeneral) {
          const nuevaDescIti = iti.descripcionGeneral.replace(/Recorrido de\s*[\d\.]+\s*km/i, `Recorrido de ${distKmNum} km`);
          await dbQuery.run('UPDATE ItinerarioGeneral SET descripcionGeneral = ? WHERE id = ?', [nuevaDescIti, act.itinerarioId]);
        }
      }

      // Actualizar estadísticas agregadas del viaje (desglose_transporte, total_km_caminando, etc.)
      await actualizarEstadisticasTotalesViaje(act.viajePrevistoId);
    }

    console.log(`✅ [SYNC CANÓNICO] Actividad ${actId} y Viaje ${act.viajePrevistoId} sincronizados a ${distKmNum} km (${distMetrosNum} m)`);
    res.json({ success: true, distanciaKm: distKmNum, distanciaMetros: distMetrosNum });
  } catch (err) {
    console.error('❌ Error sincronizando distancia canónica:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE eliminar actividad
app.delete('/actividades/:id', async (req, res) => {
  const id = req.params.id;

  try {
    console.log(`🗑️ Eliminando actividad ${id} integralmente...`);

    // 1. Obtener datos de la actividad para localizar su carpeta física
    const actividad = await dbQuery.get('SELECT viajePrevistoId FROM actividades WHERE id = ?', [id]);

    if (actividad) {
      // 2. Limpieza de Sistema de Archivos
      // Usamos la estructura: uploads/<viajeId>/<actividadId>
      const actividadFolder = path.join(uploadsPath, actividad.viajePrevistoId.toString(), id.toString());

      if (fs.existsSync(actividadFolder)) {
        try {
          fs.rmSync(actividadFolder, { recursive: true, force: true });
          console.log(`  📂 Carpeta de actividad eliminada (limpieza total): ${actividadFolder}`);
        } catch (e) { console.warn(`  ⚠️ No se pudo eliminar la carpeta física de la actividad ${id}:`, e.message); }
      }
    }

    // 3. Borrado en BD
    // Gracias al PRAGMA foreign_keys = ON, esto borrará:
    // archivos -> archivos_asociados
    const result = await dbQuery.run('DELETE FROM actividades WHERE id = ?', [id]);

    res.json({
      success: true,
      mensaje: `Actividad ${id} y sus archivos eliminados correctamente`,
      cambios: result.changes
    });

  } catch (error) {
    console.error(`❌ Error fatal eliminando actividad ${id}:`, error.message);
    res.status(500).json({ error: error.message });
  }
});

// ----------------------------------------
// NUEVOS ENDPOINTS PARA VER ARCHIVOS
// ----------------------------------------

// GET GPX de una actividad (soporta tanto /actividades/:id/gpx como /api/actividades/:id/gpx)
app.get(['/actividades/:id/gpx', '/api/actividades/:id/gpx'], (req, res) => {
  const id = req.params.id;

  db.get('SELECT * FROM actividades WHERE id = ?', [id], (err, actividad) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!actividad) {
      return res.status(404).json({ error: 'Actividad no encontrada' });
    }

    // 1. Si ya existe un archivo GPX físico asociado
    if (actividad.rutaGpxCompleto) {
      const filePath = path.join(uploadsPath, actividad.rutaGpxCompleto);
      if (fs.existsSync(filePath)) {
        res.setHeader('Content-Type', 'application/gpx+xml');
        res.setHeader('Content-Disposition', `attachment; filename="recorrido_${id}.gpx"`);
        return res.sendFile(filePath);
      }
      const watchGpxRelative = actividad.rutaGpxCompleto.replace('recorrido.gpx', 'recorrido_reloj.gpx');
      const watchFilePath = path.join(uploadsPath, watchGpxRelative);
      if (fs.existsSync(watchFilePath)) {
        res.setHeader('Content-Type', 'application/gpx+xml');
        res.setHeader('Content-Disposition', `attachment; filename="recorrido_${id}.gpx"`);
        return res.sendFile(watchFilePath);
      }
    }

    // 2. Si no tiene rutaGpxCompleto (o no existe el archivo), generar GPX sintético desde fotos/vídeos o plantilla limpia
    db.all(
      'SELECT geolocalizacion, fechaCreacion, horaCaptura, nombreArchivo FROM archivos WHERE actividadId = ? AND geolocalizacion IS NOT NULL',
      [id],
      (errFiles, files) => {
        const points = [];
        if (!errFiles && files && files.length > 0) {
          files.forEach(f => {
            try {
              const geo = typeof f.geolocalizacion === 'string' ? JSON.parse(f.geolocalizacion) : f.geolocalizacion;
              if (geo && (geo.latitud !== undefined || geo.lat !== undefined) && (geo.longitud !== undefined || geo.lng !== undefined)) {
                points.push({
                  lat: Number(geo.latitud !== undefined ? geo.latitud : geo.lat),
                  lng: Number(geo.longitud !== undefined ? geo.longitud : geo.lng),
                  ele: Number(geo.altitud || geo.ele || 0),
                  time: f.horaCaptura || f.fechaCreacion || new Date().toISOString(),
                  name: f.nombreArchivo || 'Foto'
                });
              }
            } catch (e) {}
          });
        }

        let gpxContent = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="TravelMemoryApp" xmlns="http://www.topografix.com/GPX/1/1">\n  <metadata>\n    <name>${(actividad.nombre || 'Recorrido').replace(/</g, '&lt;')}</name>\n  </metadata>\n  <trk>\n    <name>${(actividad.nombre || 'Recorrido').replace(/</g, '&lt;')}</name>\n    <trkseg>`;

        if (points.length > 0) {
          points.forEach(pt => {
            gpxContent += `\n      <trkpt lat="${pt.lat}" lon="${pt.lng}">\n        <ele>${pt.ele}</ele>\n        <time>${pt.time}</time>\n        <name>${(pt.name || '').replace(/</g, '&lt;')}</name>\n      </trkpt>`;
          });
        }

        gpxContent += `\n    </trkseg>\n  </trk>\n</gpx>`;

        res.setHeader('Content-Type', 'application/gpx+xml');
        res.setHeader('Content-Disposition', `attachment; filename="recorrido_${id}.gpx"`);
        return res.send(gpxContent);
      }
    );
  });
});

// GET PNG del mapa de una actividad
app.get('/actividades/:id/mapa', (req, res) => {
  const id = req.params.id;

  db.get(
    'SELECT rutaMapaCompleto FROM actividades WHERE id = ?',
    [id],
    (err, row) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!row || !row.rutaMapaCompleto) {
        return res.status(404).json({ error: 'Mapa PNG no encontrado' });
      }

      const filePath = path.join(uploadsPath, row.rutaMapaCompleto);

      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'Archivo PNG no existe' });
      }

      res.setHeader('Content-Type', 'image/png');
      res.sendFile(filePath);
    }
  );
});

// GET Estadísticas JSON de una actividad
app.get('/actividades/:id/estadisticas', (req, res) => {
  const id = req.params.id;

  db.get(
    `SELECT 
      distanciaKm, distanciaMetros, duracionSegundos, duracionFormateada,
      velocidadMediaKmh, velocidadMaximaKmh, velocidadMinimaKmh,
      calorias, pasosEstimados, puntosGPS, perfilTransporte,
      horaInicio, horaFin, nombre, descripcion, rutaEstadisticas, rutaManifest
    FROM actividades WHERE id = ?`,
    [id],
    async (err, row) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!row) {
        return res.status(404).json({ error: 'Actividad no encontrada' });
      }

      // Formato de estadísticas base
      const estadisticas = {
        nombre: row.nombre,
        descripcion: row.descripcion,
        horario: {
          inicio: row.horaInicio,
          fin: row.horaFin
        },
        distancia: {
          km: row.distanciaKm,
          metros: row.distanciaMetros
        },
        duracion: {
          formateada: row.duracionFormateada,
          segundos: row.duracionSegundos
        },
        velocidad: {
          media: row.velocidadMediaKmh,
          maxima: row.velocidadMaximaKmh,
          minima: row.velocidadMinimaKmh
        },
        energia: {
          calorias: row.calorias,
          pasos: row.pasosEstimados
        },
        tracking: {
          puntosGPS: row.puntosGPS,
          perfilTransporte: row.perfilTransporte
        },
        desgloseTransporte: [] // Por defecto vacío
      };

      // ✨ MEJORADO: Enriquecer con ambos JSONs (manifest y estadísticas)
      const dataExtra = {
        manifest: {},
        stats: {},
        altitud: { min: null, max: null, ganancia: null, perdida: null },
        ritmo: { medio: null, maximo: null },
        detallesApp: { nombre: 'AudioPhotoApp', version: null, dispositivo: null }
      };

      const parseNum = (val) => {
        if (val === undefined || val === null || val === '') return null;
        if (typeof val === 'string') return parseFloat(val.replace(/[^\d.-]/g, '')) || 0;
        return parseFloat(val);
      };

      // 1. Cargar Manifest
      if (row.rutaManifest) {
        try {
          const manifestPath = path.join(uploadsPath, row.rutaManifest);
          if (fs.existsSync(manifestPath)) {
            dataExtra.manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            dataExtra.detallesApp.version = dataExtra.manifest.version || null;
            dataExtra.detallesApp.dispositivo = dataExtra.manifest.dispositivo || null;
          }
        } catch (e) { console.warn('⚠️ Error manifest:', e.message); }
      }

      // 2. Cargar Estadísticas Detalladas
      if (row.rutaEstadisticas) {
        try {
          const statsPath = path.join(uploadsPath, row.rutaEstadisticas);
          if (fs.existsSync(statsPath)) {
            dataExtra.stats = JSON.parse(fs.readFileSync(statsPath, 'utf8'));

            // 🔍 DEBUG (Temporal): Ver claves de estadisticas.json
            console.log('📋 CLAVES estadisticas.json:', Object.keys(dataExtra.stats));

            // Extraer Altitud
            dataExtra.altitud.min = parseNum(dataExtra.stats.altitudMinima || dataExtra.stats.altitud_min || dataExtra.stats.min_alt || dataExtra.stats.altitud_minima);
            dataExtra.altitud.max = parseNum(dataExtra.stats.altitudMaxima || dataExtra.stats.altitud_max || dataExtra.stats.max_alt || dataExtra.stats.altitud_maxima);
            dataExtra.altitud.ganancia = parseNum(dataExtra.stats.desnivelPositivo || dataExtra.stats.ganancia_altitud || dataExtra.stats.ascenso || dataExtra.stats.altitude_gain);
            dataExtra.altitud.perdida = parseNum(dataExtra.stats.desnivelNegativo || dataExtra.stats.perdida_altitud || dataExtra.stats.descenso || dataExtra.stats.altitude_loss);

            // Extraer Ritmo (Pace)
            dataExtra.ritmo.medio = dataExtra.stats.ritmoMedio || dataExtra.stats.ritmo_medio || dataExtra.stats.v_pace;
            dataExtra.ritmo.maximo = dataExtra.stats.ritmoMaximo || dataExtra.stats.ritmo_maximo;

            // Extraer Tiempos (NUEVO)
            estadisticas.tiempos = {
              enMarcha: dataExtra.stats.tiempoMarcha || dataExtra.stats.tiempoEnMarcha || dataExtra.stats.en_marcha || dataExtra.stats['En marcha'],
              parado: dataExtra.stats.tiempoParada || dataExtra.stats.tiempoParada || dataExtra.stats.parado || dataExtra.stats['Parado'],
              pausado: dataExtra.stats.tiempoPausa || dataExtra.stats.tiempoPausa || dataExtra.stats.pausado || dataExtra.stats['Pausado']
            };

            // Extraer Ida y Vuelta (NUEVO)
            if (dataExtra.stats.ida || dataExtra.stats.round_trip?.ida || dataExtra.stats['Ida']) {
              const ida = dataExtra.stats.ida || dataExtra.stats.round_trip?.ida || dataExtra.stats['Ida'];
              const vuelta = dataExtra.stats.vuelta || dataExtra.stats.round_trip?.vuelta || dataExtra.stats['Vuelta'];
              estadisticas.idaVuelta = {
                ida: { km: parseNum(ida.km || ida.distancia_km), tiempo: ida.tiempo || ida.duracion_formateada },
                vuelta: { km: parseNum(vuelta.km || vuelta.distancia_km), tiempo: vuelta.tiempo || vuelta.duracion_formateada }
              };
            }

            if (dataExtra.stats.desgloseTransporte) {
              estadisticas.desgloseTransporte = dataExtra.stats.desgloseTransporte.map(item => {
                const durStr = item.duracionFormateada || item.tiempoFormateado || item.duracion_ui || (item.duracionSegundos ? new Date(item.duracionSegundos * 1000).toISOString().substr(11, 8) : '00:00:00');
                return {
                  ...item,
                  duracionFormateada: durStr
                };
              });
              console.log(`📊 [DEBUG] Desglose detectado: ${estadisticas.desgloseTransporte.length} segmentos. Claves primer seg: ${Object.keys(estadisticas.desgloseTransporte[0] || {}).join(', ')}`);
            }

            console.log(`📊 [STATS] vMedia: ${dataExtra.stats.velocidadMedia}, vMax: ${dataExtra.stats.velocidadMaxima}`);
          }
        } catch (e) { console.warn('⚠️ Error stats:', e.message); }
      }

      // 3. Fusionar campos en objeto base (PRIORIDAD: JSON > DB)
      const sources = [dataExtra.stats, dataExtra.manifest.estadisticas || {}, dataExtra.manifest];
      const getField = (keys) => {
        for (const src of sources) {
          for (const key of keys) {
            if (src && src[key] !== undefined && src[key] !== null && src[key] !== '') return src[key];
          }
        }
        return null;
      };

      // ✨ PRIORIDAD JSON: Sobrescribir valores del GPX/DB si el JSON tiene datos oficiales (incluso si es 0)
      const jsonVelMedia = parseNum(getField(['velocidadMedia', 'velocidad_media_kmh', 'velocidadMediaKmh', 'v_media', 'velocidad_media', 'avg_speed', 'V. Media', 'avgSpeed']));
      if (jsonVelMedia !== null && !isNaN(jsonVelMedia)) estadisticas.velocidad.media = jsonVelMedia;

      const jsonVelMax = parseNum(getField(['velocidadMaxima', 'velocidad_maxima_kmh', 'velocidadMaximaKmh', 'v_maxima', 'velocidad_maxima', 'max_speed', 'V. Máxima', 'maxSpeed']));
      if (jsonVelMax !== null && !isNaN(jsonVelMax)) estadisticas.velocidad.maxima = jsonVelMax;

      const jsonCalorias = parseInt(parseNum(getField(['calorias', 'calorias_kcal', 'calories', 'cals', 'kcal', 'Calorías'])));
      if (jsonCalorias !== null && !isNaN(jsonCalorias)) estadisticas.energia.calorias = jsonCalorias;

      const jsonPasos = parseInt(getField(['pasos', 'pasos_totales', 'pasos_estimados', 'pasosEstimados', 'num_pasos', 'steps', 'Pasos']));
      if (jsonPasos !== null && !isNaN(jsonPasos)) estadisticas.energia.pasos = jsonPasos;

      const jsonPuntosGPS = parseInt(getField(['puntosGPS', 'numeroPuntos', 'puntos_gps', 'numero_puntos', 'num_puntos', 'log_count', 'points', 'Puntos GPS', 'numLog', 'gps_count', 'logCount']));
      if (jsonPuntosGPS !== null && !isNaN(jsonPuntosGPS)) estadisticas.tracking.puntosGPS = jsonPuntosGPS;

      const jsonDuracion = getField(['tiempoEmpleado', 'duracion_ui', 'tiempo_total', 'tiempoTotal']);
      if (jsonDuracion !== null && jsonDuracion !== '') estadisticas.duracion.formateada = jsonDuracion;

      // ✨ EXTRACCIÓN DE DATOS RICOS: Cadencia, zancada y conteo multimedia
      estadisticas.cadencia = parseInt(getField(['cadencia', 'cadence', 'cadencia_pasos'])) || 0;
      estadisticas.zancada = parseInt(getField(['zancada', 'stride', 'zancada_cm'])) || 0;
      estadisticas.multimedia = {
        fotos: parseInt(getField(['fotos', 'photos'])) || 0,
        videos: parseInt(getField(['videos', 'videos'])) || 0
      };

      // ✨ SEGURO: Si vMax es 0 pero vMedia > 0, usar vMedia como suelo
      if ((!estadisticas.velocidad.maxima || estadisticas.velocidad.maxima === 0) && estadisticas.velocidad.media > 0) {
        estadisticas.velocidad.maxima = estadisticas.velocidad.media;
        console.log(`⚖️ [FLOOR] Aplicando suelo de velocidad media a máxima: ${estadisticas.velocidad.maxima}`);
      }

      // ✨ FALLBACK: Si sigue siendo 0, intentar contar puntos en el GPX real
      if (estadisticas.tracking.puntosGPS === 0 && row.rutaManifest) {
        try {
          // rutaManifest: '101/170/metadata/manifest.json'
          const manifestDir = path.dirname(row.rutaManifest); // '101/170/metadata'
          const actividadDir = path.dirname(manifestDir);   // '101/170'
          const gpxPath = path.join(uploadsPath, actividadDir, 'gpx', 'recorrido.gpx');

          console.log(`🔍 [FALLBACK] Buscando GPX para contar puntos en: ${gpxPath}`);

          if (fs.existsSync(gpxPath)) {
            const gpxContent = fs.readFileSync(gpxPath, 'utf8');
            const pointCount = (gpxContent.match(/<trkpt/g) || []).length;
            if (pointCount > 0) {
              estadisticas.tracking.puntosGPS = pointCount;
              console.log(`📊 [FALLBACK] Puntos GPS calculados: ${pointCount}`);
            }
          }
        } catch (e) { console.warn('⚠️ [FALLBACK] Error contando puntos GPX:', e.message); }
      }

      // 3.5. Si la actividad tiene segmentos con ediciones manuales (o modos específicos), calcular el desglose dinámico real
      try {
        const segRows = await dbQuery.all('SELECT * FROM segments WHERE actividadId = ? ORDER BY segmentOrder ASC', [id]);
        if (segRows && segRows.length > 0 && segRows.some(s => s.source !== 'original')) {
          function calcDistM(lat1, lon1, lat2, lon2) {
            const R = 6371e3;
            const phi1 = (lat1 * Math.PI) / 180;
            const phi2 = (lat2 * Math.PI) / 180;
            const dphi = ((lat2 - lat1) * Math.PI) / 180;
            const dlam = ((lon2 - lon1) * Math.PI) / 180;
            const a = Math.sin(dphi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlam / 2) ** 2;
            return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
          }
          function resolveAnchorIdx(anchor, ptsList) {
            if (!ptsList || ptsList.length === 0) return -1;
            if (anchor && anchor.time) {
              const aTime = new Date(anchor.time).getTime();
              let bestIdx = -1, minDiff = Infinity;
              for (let i = 0; i < ptsList.length; i++) {
                if (ptsList[i].time) {
                  const diff = Math.abs(new Date(ptsList[i].time).getTime() - aTime);
                  if (diff < minDiff) { minDiff = diff; bestIdx = i; }
                }
              }
              if (bestIdx !== -1 && minDiff < 2000) return bestIdx;
            }
            return -1;
          }

          let replayed = [];
          for (const seg of segRows) {
            const pts = JSON.parse(seg.points_json || '[]');
            if (!pts || pts.length === 0) continue;
            if (seg.source === 'original' || seg.source === 'user-append') {
              replayed.push(...pts);
            } else if (seg.source === 'user-prepend') {
              replayed.unshift(...pts);
            } else if (seg.source === 'user-override' || seg.source === 'user-insert') {
              const idxA = resolveAnchorIdx(pts[0], replayed);
              const idxB = resolveAnchorIdx(pts[pts.length - 1], replayed);
              if (idxA !== -1 && idxB !== -1) {
                replayed.splice(Math.min(idxA, idxB), Math.abs(idxB - idxA) + 1, ...pts);
              }
            } else if (seg.source === 'user-delete') {
              const idxA = resolveAnchorIdx(pts[0], replayed);
              const idxB = resolveAnchorIdx(pts[1] || pts[pts.length - 1], replayed);
              if (idxA !== -1 && idxB !== -1) {
                replayed.splice(Math.min(idxA, idxB), Math.abs(idxB - idxA) + 1);
              }
            }
          }

          if (replayed.length > 0) {
            const modeMap = {
              walking: { nombre: 'Caminar', icono: 'walk', tipo: 'walking' },
              driving: { nombre: 'Coche', icono: 'car', tipo: 'driving' },
              bus: { nombre: 'Autobús', icono: 'bus', tipo: 'bus' },
              train: { nombre: 'Tren', icono: 'train', tipo: 'train' },
              plane: { nombre: 'Avión', icono: 'plane', tipo: 'plane' },
              boat: { nombre: 'Barco', icono: 'ship', tipo: 'boat' },
              cycling: { nombre: 'Bicicleta', icono: 'bike', tipo: 'cycling' },
              running: { nombre: 'Correr', icono: 'run', tipo: 'running' }
            };

            const dynDesglose = [];
            let curMode = replayed[0]?.mode || 'walking';
            let curDist = 0;
            let curSecs = 0;

            for (let i = 1; i < replayed.length; i++) {
              const d = calcDistM(replayed[i - 1].lat, replayed[i - 1].lng, replayed[i].lat, replayed[i].lng);
              const pMode = replayed[i].mode || curMode;
              if (pMode !== curMode) {
                const info = modeMap[curMode] || { nombre: curMode, icono: 'route', tipo: curMode };
                dynDesglose.push({
                  nombre: info.nombre,
                  tipo: info.tipo,
                  icono: info.icono,
                  distanciaMetros: Math.round(curDist),
                  distanciaKm: parseFloat((curDist / 1000).toFixed(2)),
                  duracionSegundos: Math.round(curSecs),
                  duracionFormateada: new Date(curSecs * 1000).toISOString().substr(11, 8)
                });
                curMode = pMode;
                curDist = 0;
                curSecs = 0;
              }
              curDist += d;
              if (replayed[i - 1].time && replayed[i].time) {
                curSecs += Math.max(0, (new Date(replayed[i].time).getTime() - new Date(replayed[i - 1].time).getTime()) / 1000);
              }
            }

            if (curDist > 0 || dynDesglose.length === 0) {
              const info = modeMap[curMode] || { nombre: curMode, icono: 'route', tipo: curMode };
              dynDesglose.push({
                nombre: info.nombre,
                tipo: info.tipo,
                icono: info.icono,
                distanciaMetros: Math.round(curDist),
                distanciaKm: parseFloat((curDist / 1000).toFixed(2)),
                duracionSegundos: Math.round(curSecs),
                duracionFormateada: new Date(curSecs * 1000).toISOString().substr(11, 8)
              });
            }

            if (dynDesglose.length > 0) {
              estadisticas.desgloseTransporte = dynDesglose;
              const maxSeg = dynDesglose.reduce((max, s) => s.distanciaMetros > (max?.distanciaMetros || 0) ? s : max, null);
              if (maxSeg) {
                estadisticas.transportePrincipal = { id: maxSeg.tipo, nombre: maxSeg.nombre };
                estadisticas.tracking.perfilTransporte = maxSeg.tipo;
              }
              estadisticas.tracking.puntosGPS = replayed.length;

              const totalDynDistMeters = dynDesglose.reduce((sum, s) => sum + (s.distanciaMetros || 0), 0);
              const totalDynDistKm = parseFloat((totalDynDistMeters / 1000).toFixed(2));
              if (totalDynDistMeters > 0) {
                estadisticas.distancia = {
                  km: totalDynDistKm,
                  metros: totalDynDistMeters
                };
                estadisticas.distanciaKm = totalDynDistKm;
                estadisticas.km = totalDynDistKm;

                if (row.distanciaKm !== totalDynDistKm) {
                  db.run('UPDATE actividades SET distanciaKm = ?, distanciaMetros = ?, perfilTransporte = ? WHERE id = ?',
                    [totalDynDistKm, totalDynDistMeters, maxSeg ? maxSeg.tipo : row.perfilTransporte, id]
                  );
                }
              }
            }
          }
        }
      } catch (segCalcErr) {
        console.warn('⚠️ Error calculando desglose dinámico de segmentos:', segCalcErr.message);
      }

      // 4. Normalizar Desglose (Evitar NaN en frontend y preservar tipos de transporte)
      if (estadisticas.desgloseTransporte && Array.isArray(estadisticas.desgloseTransporte)) {
        estadisticas.desgloseTransporte = estadisticas.desgloseTransporte.map(seg => ({
          ...seg,
          tipo: seg.tipo || seg.profileId || (seg.nombre && seg.nombre.toLowerCase().includes('coche') ? 'driving' : seg.nombre && seg.nombre.toLowerCase().includes('caminar') ? 'walking' : 'walking'),
          nombre: seg.nombre || seg.profileName || 'Desconocido',
          distanciaMetros: seg.distanciaMetros || seg.distancia_m || seg.distance || (parseNum(seg.km || seg.distanciaKm || seg.distancia_km || seg.distancia || 0) * 1000),
          distanciaKm: parseNum(seg.km || seg.distanciaKm || seg.distancia_km || seg.distancia || 0),
          duracionFormateada: seg.tiempoEmpleado || seg.duracionFormateada || seg.duracion_formateada || seg.tiempo || seg.duracion || '00:00:00'
        }));
      }

      // ✨ FALLBACK: Asegurar transportePrincipal si no está en stats JSON
      if (!estadisticas.transportePrincipal) {
        const rawTp = getField(['transportePrincipal', 'transporte_principal', 'perfilTransporte', 'perfil_transporte']);
        if (rawTp) {
          estadisticas.transportePrincipal = typeof rawTp === 'object' ? rawTp : { nombre: String(rawTp) };
        } else if (row.perfilTransporte) {
          estadisticas.transportePrincipal = { nombre: String(row.perfilTransporte) };
        }
      }

      // Añadir data extra y info de depuración
      estadisticas.altitud = dataExtra.altitud;
      estadisticas.ritmo = dataExtra.ritmo;
      estadisticas.app = dataExtra.detallesApp;
      estadisticas.debug = {
        calculoPuntosGPS: estadisticas.tracking.puntosGPS > 0 ? 'Exitoso' : 'Fallo',
        puntosContados: estadisticas.tracking.puntosGPS
      };
      estadisticas.raw = {
        manifest: dataExtra.manifest,
        stats: dataExtra.stats
      };

      res.json(estadisticas);
    }
  );
});

// GET Visual Session JSON de una actividad (Modo Alta Fidelidad)
app.get('/actividades/:id/visual-session', (req, res) => {
  const id = req.params.id;

  db.get(
    'SELECT rutaVisualSession FROM actividades WHERE id = ?',
    [id],
    (err, row) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!row || !row.rutaVisualSession) {
        return res.status(404).json({ error: 'visual_session.json no disponible para esta actividad' });
      }

      const filePath = path.join(uploadsPath, row.rutaVisualSession);

      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'Archivo visual_session.json no existe en disco' });
      }

      try {
        const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        res.json(data);
      } catch (parseErr) {
        console.error('❌ [visual-session] Error parseando JSON:', parseErr.message);
        res.status(500).json({ error: 'El archivo visual_session.json está corrupto' });
      }
    }
  );
});

console.log('✅ Endpoints de visualización de archivos registrados correctamente');

// ============================================
// 🎬 ENDPOINTS: VÍDEO RUTA PRE-RENDERIZADO (OPCIÓN A)
// ============================================

// ============================================
// 🎬 ENDPOINTS VÍDEO POR SUBTRAMOS (TRAVEL MEMORY)
// ============================================

// 1. GET comprobar vídeo de un subtramo específico (origen -> destino)
app.get(['/actividades/:id/subtramos/video', '/api/actividades/:id/subtramos/video'], (req, res) => {
  const actId = req.params.id;
  const origen = parseInt(req.query.origen, 10);
  const destino = parseInt(req.query.destino, 10);

  if (isNaN(origen) || isNaN(destino)) {
    return res.status(400).json({ error: 'Parámetros origen y destino son requeridos y deben ser numéricos' });
  }

  db.get(
    'SELECT url_video FROM actividades_videos_subtramos WHERE id_actividad = ? AND id_parada_origen = ? AND id_parada_destino = ?',
    [actId, origen, destino],
    (err, row) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!row || !row.url_video) {
        return res.json({ existe: false, url: null });
      }

      const fullPath = path.join(uploadsPath, row.url_video);
      if (fs.existsSync(fullPath)) {
        return res.json({
          existe: true,
          rutaRelativa: row.url_video,
          url: `/uploads/${row.url_video.replace(/\\/g, '/')}`
        });
      }
      res.json({ existe: false, url: null });
    }
  );
});

// 2. GET obtener todos los vídeos de subtramos de una actividad (pre-caching ultra rápido)
app.get(['/actividades/:id/subtramos/videos', '/api/actividades/:id/subtramos/videos'], (req, res) => {
  const actId = req.params.id;
  db.all(
    'SELECT id_parada_origen, id_parada_destino, url_video FROM actividades_videos_subtramos WHERE id_actividad = ?',
    [actId],
    (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      const videosValidos = (rows || []).filter(r => {
        const fullPath = path.join(uploadsPath, r.url_video);
        return fs.existsSync(fullPath);
      }).map(r => ({
        id_parada_origen: r.id_parada_origen,
        id_parada_destino: r.id_parada_destino,
        url: `/uploads/${r.url_video.replace(/\\/g, '/')}`
      }));
      res.json({ success: true, videos: videosValidos });
    }
  );
});

// 3. POST subir y registrar vídeo de subtramo pre-renderizado
app.post(['/actividades/:id/subtramos/video', '/api/actividades/:id/subtramos/video'], upload.single('video'), async (req, res) => {
  const id = req.params.id;
  if (!req.file) {
    return res.status(400).json({ error: 'No se ha proporcionado archivo de vídeo' });
  }

  const idParadaOrigen = parseInt(req.body.idParadaOrigen, 10);
  const idParadaDestino = parseInt(req.body.idParadaDestino, 10);

  if (isNaN(idParadaOrigen) || isNaN(idParadaDestino)) {
    try { if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); } catch (e) {}
    return res.status(400).json({ error: 'idParadaOrigen e idParadaDestino son requeridos y deben ser numéricos' });
  }

  try {
    const act = await dbQuery.get('SELECT id, viajePrevistoId, itinerarioId FROM actividades WHERE id = ?', [id]);
    if (!act) {
      try { if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); } catch (e) {}
      return res.status(404).json({ error: 'Actividad no encontrada' });
    }

    const viajeId = act.viajePrevistoId || 'general';
    const itinerarioId = act.itinerarioId || '0';
    const targetDir = path.join(uploadsPath, String(viajeId), String(itinerarioId), 'videos');
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    // Nomenclatura inmutable: uploads/{viajeId}/{itinerarioId}/videos/ruta_{idActividad}_origen_{idParadaOrigen}_destino_{idParadaDestino}.mp4
    const finalFileName = `ruta_${id}_origen_${idParadaOrigen}_destino_${idParadaDestino}.mp4`;
    const finalFilePath = path.join(targetDir, finalFileName);
    const relPath = path.relative(uploadsPath, finalFilePath).replace(/\\/g, '/');

    const tempInput = req.file.path;
    const duracionObjetivo = parseFloat(req.body.duracionSegundos) || 7.5;

    // Detectar duración real del archivo subido con FFmpeg
    const duracionRealSubida = await new Promise((resolve) => {
      exec(`${FFMPEG_BIN} -i "${tempInput}"`, (err, stdout, stderr) => {
        const m = (stderr || '').match(/Duration:\s*(\d+):(\d+):(\d+(\.\d+)?)/);
        if (m) {
          const h = parseFloat(m[1]);
          const min = parseFloat(m[2]);
          const s = parseFloat(m[3]);
          resolve(h * 3600 + min * 60 + s);
        } else {
          resolve(0);
        }
      });
    });

    let filtroTiempo = '';
    if (duracionObjetivo > 0 && duracionRealSubida > 0) {
      const ratio = duracionRealSubida / duracionObjetivo;
      // Si la duración grabada difiere en más de un 15% (lag de CPU o throttling en pestañas inactivas)
      if (ratio > 1.15 || ratio < 0.85) {
        const factorVelocidad = duracionObjetivo / duracionRealSubida;
        filtroTiempo = `-vf "setpts=${factorVelocidad.toFixed(6)}*PTS" -r 30 -t ${duracionObjetivo}`;
        console.log(`⏱️ [VideoSubtramo] Ajuste automático de velocidad ffmpeg: ${duracionRealSubida.toFixed(2)}s -> ${duracionObjetivo.toFixed(2)}s (factor ${factorVelocidad.toFixed(4)})`);
      }
    }

    // FFmpeg obligatorio con -movflags +faststart para streaming instantáneo
    const cmd = `${FFMPEG_BIN} -y -i "${tempInput}" ${filtroTiempo} -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p -movflags +faststart "${finalFilePath}"`;
    exec(cmd, async (ffmpegErr, stdout, stderr) => {
      try { if (fs.existsSync(tempInput)) fs.unlinkSync(tempInput); } catch (e) {}

      if (ffmpegErr) {
        console.warn('⚠️ [VideoSubtramo] ffmpeg avisó al optimizar, usando copia directa:', ffmpegErr.message);
        try {
          fs.copyFileSync(tempInput, finalFilePath);
        } catch (copyErr) {
          return res.status(500).json({ error: 'Error procesando archivo de vídeo', detalle: copyErr.message });
        }
      }

      await dbQuery.run(
        `INSERT OR REPLACE INTO actividades_videos_subtramos (id_actividad, id_parada_origen, id_parada_destino, url_video, fechaCreacion)
         VALUES (?, ?, ?, ?, ?)`,
        [id, idParadaOrigen, idParadaDestino, relPath, new Date().toISOString()]
      );

      console.log(`🎬 [VideoSubtramo] Vídeo registrado para actividad ${id} (Parada #${idParadaOrigen} -> Parada #${idParadaDestino}): ${relPath}`);
      res.json({
        success: true,
        rutaRelativa: relPath,
        url: `/uploads/${relPath}`
      });
    });

  } catch (error) {
    console.error('❌ [VideoSubtramo] Error:', error);
    try { if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); } catch (e) {}
    res.status(500).json({ error: 'Error procesando vídeo de subtramo', detalle: error.message });
  }
});

// 3.b POST optimizar vídeo completo para máxima compatibilidad con WhatsApp (H.264/AAC + faststart)
app.post(['/video/optimizar-whatsapp', '/api/video/optimizar-whatsapp'], upload.single('video'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No se ha proporcionado archivo de vídeo' });
  }

  const tempInput = req.file.path;
  const tempOutput = path.join(path.dirname(tempInput), `whatsapp_${Date.now()}_${Math.random().toString(36).substring(7)}.mp4`);

  // FFmpeg H.264 Main Profile + AAC + yuv420p + faststart (estándar universal WhatsApp móvil/web)
  const cmd = `"${FFMPEG_BIN}" -y -i "${tempInput}" -c:v libx264 -preset fast -profile:v main -level 4.0 -pix_fmt yuv420p -b:v 3000k -maxrate 4000k -bufsize 8000k -c:a aac -b:a 128k -ar 44100 -ac 2 -movflags +faststart "${tempOutput}"`;

  console.log('🎬 [FFMPEG] Optimizando película de viaje para WhatsApp...');
  exec(cmd, (err) => {
    try { if (fs.existsSync(tempInput)) fs.unlinkSync(tempInput); } catch (e) {}

    if (err) {
      console.error('❌ Error optimizando vídeo para WhatsApp con ffmpeg:', err.message);
      try { if (fs.existsSync(tempOutput)) fs.unlinkSync(tempOutput); } catch (e) {}
      return res.status(500).json({ error: 'Error procesando vídeo con ffmpeg: ' + err.message });
    }

    console.log('✅ [FFMPEG] Película optimizada con éxito para WhatsApp. Enviando stream...');
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', 'attachment; filename="pelicula_viaje_whatsapp.mp4"');
    
    const readStream = fs.createReadStream(tempOutput);
    readStream.pipe(res);
    readStream.on('close', () => {
      try { if (fs.existsSync(tempOutput)) fs.unlinkSync(tempOutput); } catch (e) {}
    });
  });
});

// 4. DELETE eliminar vídeo de subtramo específico
app.delete(['/actividades/:id/subtramos/video', '/api/actividades/:id/subtramos/video'], async (req, res) => {
  const id = req.params.id;
  const origen = parseInt(req.query.origen, 10);
  const destino = parseInt(req.query.destino, 10);

  try {
    const row = await dbQuery.get(
      'SELECT url_video FROM actividades_videos_subtramos WHERE id_actividad = ? AND id_parada_origen = ? AND id_parada_destino = ?',
      [id, origen, destino]
    );
    if (row && row.url_video) {
      const fullPath = path.join(uploadsPath, row.url_video);
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath);
      }
      await dbQuery.run(
        'DELETE FROM actividades_videos_subtramos WHERE id_actividad = ? AND id_parada_origen = ? AND id_parada_destino = ?',
        [id, origen, destino]
      );
    }
    res.json({ success: true, message: 'Vídeo de subtramo eliminado' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 3.c GESTIÓN DE LA INTRO 3D PERSONALIZADA DEL VIAJE
app.post(['/viajes/:id/intro-video', '/api/viajes/:id/intro-video'], upload.single('video'), async (req, res) => {
  const viajeId = req.params.id;
  if (!req.file) {
    return res.status(400).json({ error: 'No se ha proporcionado archivo de vídeo para la intro' });
  }

  const targetDir = path.join(uploadsPath, String(viajeId));
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  const finalFileName = `intro_3d_${viajeId}.mp4`;
  const finalFilePath = path.join(targetDir, finalFileName);
  const relPath = `/uploads/${viajeId}/${finalFileName}`;
  const tempInput = req.file.path;

  // Audio acústico ambiental y de apertura de la intro de referencia
  const baseAudio = path.resolve(__dirname, '../assets/videos/intro-libro-3d.mp4');
  let cmd;
  if (fs.existsSync(baseAudio)) {
    cmd = `${FFMPEG_BIN} -y -fflags +genpts -i "${tempInput}" -i "${baseAudio}" -filter_complex "[0:v]fps=30,tpad=stop_mode=clone:stop_duration=12[v]" -map "[v]" -map 1:a:0? -c:v libx264 -preset fast -pix_fmt yuv420p -c:a aac -ar 44100 -ac 2 -t 10.5 -movflags +faststart "${finalFilePath}"`;
  } else {
    cmd = `${FFMPEG_BIN} -y -fflags +genpts -i "${tempInput}" -filter_complex "[0:v]fps=30,tpad=stop_mode=clone:stop_duration=12[v]" -map "[v]" -c:v libx264 -preset fast -pix_fmt yuv420p -t 10.5 -movflags +faststart "${finalFilePath}"`;
  }

  exec(cmd, (err) => {
    try { if (fs.existsSync(tempInput)) fs.unlinkSync(tempInput); } catch (e) {}

    if (err) {
      console.warn('⚠️ [IntroVideo] Advertencia en optimización FFmpeg, usando copia directa:', err.message);
      try {
        fs.copyFileSync(tempInput, finalFilePath);
      } catch (copyErr) {
        return res.status(500).json({ error: 'Error guardando intro 3D', detalle: copyErr.message });
      }
    }

    console.log(`🎬 [IntroVideo] Intro 3D personalizada registrada con éxito para Viaje #${viajeId}: ${relPath}`);
    res.json({
      success: true,
      url: relPath
    });
  });
});

app.get(['/viajes/:id/intro-video', '/api/viajes/:id/intro-video'], async (req, res) => {
  const viajeId = req.params.id;
  const finalFileName = `intro_3d_${viajeId}.mp4`;
  const finalFilePath = path.join(uploadsPath, String(viajeId), finalFileName);

  if (fs.existsSync(finalFilePath)) {
    res.json({ exists: true, url: `/uploads/${viajeId}/${finalFileName}` });
  } else {
    res.json({ exists: false, url: null });
  }
});

app.delete(['/viajes/:id/intro-video', '/api/viajes/:id/intro-video'], async (req, res) => {
  const viajeId = req.params.id;
  const finalFileName = `intro_3d_${viajeId}.mp4`;
  const finalFilePath = path.join(uploadsPath, String(viajeId), finalFileName);

  try {
    if (fs.existsSync(finalFilePath)) {
      fs.unlinkSync(finalFilePath);
    }
    console.log(`🧹 [IntroVideo] Intro 3D eliminada para Viaje #${viajeId}`);
    res.json({ success: true, message: 'Intro 3D eliminada correctamente' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post(['/viajes/:id/mapa-snapshot', '/api/viajes/:id/mapa-snapshot'], upload.single('imagen'), async (req, res) => {
  const viajeId = req.params.id;
  const tipo = req.body.tipo || 'general';
  const itinerarioId = req.body.itinerarioId || '';
  const customFileName = req.body.fileName;

  if (!req.file) {
    return res.status(400).json({ error: 'No se ha subido ningún archivo de imagen para el mapa' });
  }

  const targetDir = path.join(uploadsPath, String(viajeId));
  if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });

  let fileName = `mapa_general_${viajeId}.jpg`;
  if (customFileName && customFileName.endsWith('.jpg')) {
    fileName = customFileName;
  } else if (tipo === 'itinerario' && itinerarioId) {
    fileName = `mapa_itinerario_${itinerarioId}.jpg`;
  }

  const finalFilePath = path.join(targetDir, fileName);
  fs.copyFileSync(req.file.path, finalFilePath);
  try { fs.unlinkSync(req.file.path); } catch (e) {}

  const relUrl = `/uploads/${viajeId}/${fileName}`;
  console.log(`🗺️ [MapaSnapshot] Guardado snapshot de mapa para Viaje #${viajeId} (${tipo}): ${relUrl}`);
  res.json({ success: true, url: relUrl });
});

app.get(['/viajes/:id/mapa-snapshot', '/api/viajes/:id/mapa-snapshot'], async (req, res) => {
  const viajeId = req.params.id;
  const tipo = req.query.tipo || 'general';
  const itinerarioId = req.query.itinerarioId || '';
  const customFileName = req.query.fileName;

  let fileName = `mapa_general_${viajeId}.jpg`;
  if (customFileName && customFileName.endsWith('.jpg')) {
    fileName = customFileName;
  } else if (tipo === 'itinerario' && itinerarioId) {
    fileName = `mapa_itinerario_${itinerarioId}.jpg`;
  }

  const finalFilePath = path.join(uploadsPath, String(viajeId), fileName);
  if (fs.existsSync(finalFilePath)) {
    res.json({ exists: true, url: `/uploads/${viajeId}/${fileName}` });
  } else {
    res.json({ exists: false, url: null });
  }
});

// 3.d POST Generar película completa de viaje en el servidor con FFmpeg (Ultrarrápido y fluido 30 FPS)
let generadorPeliculaFFmpegService;
try {
  generadorPeliculaFFmpegService = require('./backend-services/generador-pelicula-ffmpeg.service');
} catch (e) {
  console.error('Error cargando generador-pelicula-ffmpeg.service:', e);
}

app.post(['/viajes/:id/generar-pelicula-servidor', '/api/viajes/:id/generar-pelicula-servidor'], express.json({ limit: '50mb' }), async (req, res) => {
  req.setTimeout(30 * 60 * 1000); // 30 minutos
  res.setTimeout(30 * 60 * 1000);
  const viajeId = req.params.id;
  const { secuencia, configuracion, infoViaje, audioViajeUrl, itinerariosAudio } = req.body;

  try {
    try {
      delete require.cache[require.resolve('./backend-services/generador-pelicula-ffmpeg.service')];
    } catch (e) {}
    generadorPeliculaFFmpegService = require('./backend-services/generador-pelicula-ffmpeg.service');
    const resultado = await generadorPeliculaFFmpegService.generarPeliculaViaje(
      viajeId,
      secuencia,
      configuracion,
      infoViaje,
      audioViajeUrl,
      itinerariosAudio
    );
    res.json(resultado);
  } catch (error) {
    console.error('❌ [FFMPEG Pelicula] Error en endpoint:', error);
    res.status(500).json({ error: error.message });
  }
});

app.post(['/viajes/:id/comprimir-whatsapp', '/api/viajes/:id/comprimir-whatsapp'], express.json({ limit: '10mb' }), async (req, res) => {
  const viajeId = req.params.id;
  const { urlVideo } = req.body;

  try {
    if (!urlVideo) return res.status(400).json({ error: 'Falta urlVideo para comprimir' });
    try {
      delete require.cache[require.resolve('./backend-services/generador-pelicula-ffmpeg.service')];
    } catch (e) {}
    generadorPeliculaFFmpegService = require('./backend-services/generador-pelicula-ffmpeg.service');

    const localVideo = generadorPeliculaFFmpegService.resolverRutaLocal(urlVideo);
    if (!localVideo || !fs.existsSync(localVideo)) {
      return res.status(404).json({ error: 'Archivo de vídeo no encontrado en el servidor' });
    }

    const carpetaViaje = path.join(__dirname, '../../uploads', String(viajeId));
    if (!fs.existsSync(carpetaViaje)) fs.mkdirSync(carpetaViaje, { recursive: true });

    const outName = `pelicula_whatsapp_${viajeId}_${Date.now()}.mp4`;
    const outPath = path.join(carpetaViaje, outName);

    const resultado = await generadorPeliculaFFmpegService.comprimirPeliculaParaWhatsApp(localVideo, outPath);
    res.json({
      success: true,
      url: `/uploads/${viajeId}/${outName}`,
      tamanoBytes: resultado.tamanoBytes,
      tamanoMB: resultado.tamanoMB
    });
  } catch (error) {
    console.error('❌ [WhatsApp Compresión] Error:', error);
    res.status(500).json({ error: error.message });
  }
});

// 5. DELETE eliminar todos los vídeos de subtramos de un itinerario (para regeneración limpia)
app.delete(['/itinerarios/:id/subtramos/videos', '/api/itinerarios/:id/subtramos/videos'], async (req, res) => {
  const itinerarioId = req.params.id;
  try {
    const rows = await dbQuery.all(
      `SELECT avs.id, avs.url_video 
       FROM actividades_videos_subtramos avs 
       JOIN actividades a ON avs.id_actividad = a.id 
       WHERE a.itinerarioId = ?`,
      [itinerarioId]
    );

    let eliminadosEnDisco = 0;
    if (rows && rows.length > 0) {
      for (const row of rows) {
        if (row.url_video) {
          const fullPath = path.join(uploadsPath, row.url_video);
          try {
            if (fs.existsSync(fullPath)) {
              fs.unlinkSync(fullPath);
              eliminadosEnDisco++;
            }
          } catch (unlinkErr) {
            console.warn(`⚠️ Error eliminando archivo físico ${fullPath}:`, unlinkErr.message);
          }
        }
      }

      await dbQuery.run(
        `DELETE FROM actividades_videos_subtramos 
         WHERE id_actividad IN (SELECT id FROM actividades WHERE itinerarioId = ?)`,
        [itinerarioId]
      );
    }

    console.log(`🧹 [Limpieza Vídeos] Itinerario ${itinerarioId}: ${rows?.length || 0} registros eliminados de BD, ${eliminadosEnDisco} archivos físicos borrados.`);
    res.json({
      success: true,
      eliminados: rows?.length || 0,
      archivosBorrados: eliminadosEnDisco,
      message: `Se han eliminado ${rows?.length || 0} vídeos de animaciones del itinerario ${itinerarioId}.`
    });
  } catch (error) {
    console.error('❌ [Limpieza Vídeos Itinerario] Error:', error);
    res.status(500).json({ error: error.message });
  }
});

// 6. DELETE eliminar todos los vídeos de subtramos de un viaje
app.delete(['/viajes/:id/subtramos/videos', '/api/viajes/:id/subtramos/videos'], async (req, res) => {
  const viajeId = req.params.id;
  try {
    const rows = await dbQuery.all(
      `SELECT avs.id, avs.url_video 
       FROM actividades_videos_subtramos avs 
       JOIN actividades a ON avs.id_actividad = a.id 
       WHERE a.viajePrevistoId = ?`,
      [viajeId]
    );

    let eliminadosEnDisco = 0;
    if (rows && rows.length > 0) {
      for (const row of rows) {
        if (row.url_video) {
          const fullPath = path.join(uploadsPath, row.url_video);
          try {
            if (fs.existsSync(fullPath)) {
              fs.unlinkSync(fullPath);
              eliminadosEnDisco++;
            }
          } catch (unlinkErr) {
            console.warn(`⚠️ Error eliminando archivo físico ${fullPath}:`, unlinkErr.message);
          }
        }
      }

      await dbQuery.run(
        `DELETE FROM actividades_videos_subtramos 
         WHERE id_actividad IN (SELECT id FROM actividades WHERE viajePrevistoId = ?)`,
        [viajeId]
      );
    }

    console.log(`🧹 [Limpieza Vídeos] Viaje ${viajeId}: ${rows?.length || 0} registros eliminados de BD, ${eliminadosEnDisco} archivos físicos borrados.`);
    res.json({
      success: true,
      eliminados: rows?.length || 0,
      archivosBorrados: eliminadosEnDisco,
      message: `Se han eliminado ${rows?.length || 0} vídeos de animaciones del viaje ${viajeId}.`
    });
  } catch (error) {
    console.error('❌ [Limpieza Vídeos Viaje] Error:', error);
    res.status(500).json({ error: error.message });
  }
});

// ----------------------------------------
// RUTAS PARA Archivos (archivos por actividad)
// ----------------------------------------

console.log('📂 Registrando rutas de archivos...');

// 1️⃣ GET archivos (con filtro opcional por actividadId)
app.get('/archivos', (req, res) => {
  const { actividadId } = req.query
  let sql = 'SELECT * FROM archivos'
  let params = []

  if (actividadId) {
    // Si actividadId es "0", buscar donde es NULL
    if (actividadId === "0") {
      sql += ' WHERE actividadId IS NULL'
    } else {
      sql += ' WHERE actividadId = ?'
      params.push(actividadId)
    }
  }

  sql += ' ORDER BY fechaCreacion DESC'

  db.all(sql, params, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message })

    // ✅ NORMALIZACIÓN: Devolver 0 si actividadId es null
    const rowsNormalizadas = rows.map(r => ({
      ...r,
      actividadId: r.actividadId === null ? 0 : r.actividadId
    }));

    console.log(`[GET /archivos] Devolviendo ${rowsNormalizadas.length} archivos`)
    res.json(rowsNormalizadas)
  })
})


// ----------------------------------------
// NUEVO: GET archivos por viaje
// ----------------------------------------
// ----------------------------------------
// NUEVO: GET archivos por itinerario
// ----------------------------------------
app.get('/archivos/itinerario/:itinerarioId', (req, res) => {
  const { itinerarioId } = req.params;

  console.log('🎯 Obteniendo archivos para itinerarioId:', itinerarioId);

  const sql = `
    SELECT a.* 
    FROM archivos a
    INNER JOIN actividades act ON a.actividadId = act.id
    WHERE act.itinerarioId = ?
    ORDER BY a.fechaCreacion DESC
  `;

  db.all(sql, [itinerarioId], (err, rows) => {
    if (err) {
      console.error('❌ Error obteniendo archivos por itinerario:', err.message);
      return res.status(500).json({ error: err.message });
    }

    // ✅ NORMALIZACIÓN
    const rowsNormalizadas = rows.map(r => ({
      ...r,
      actividadId: r.actividadId === null ? 0 : r.actividadId
    }));

    console.log(`✅ Encontrados ${rowsNormalizadas.length} archivos para itinerario ${itinerarioId}`);
    res.json(rowsNormalizadas);
  });
});

app.get('/archivos/viaje/:viajeId', (req, res) => {
  const { viajeId } = req.params;

  console.log('🎯 Obteniendo archivos para viajeId:', viajeId);

  const sql = `
    SELECT DISTINCT a.* 
    FROM archivos a
    LEFT JOIN actividades act ON a.actividadId = act.id
    WHERE act.viajePrevistoId = ?
    ORDER BY a.fechaCreacion ASC, a.horaCaptura ASC
  `;

  db.all(sql, [viajeId], (err, rows) => {
    if (err) {
      console.error('❌ Error obteniendo archivos por viaje:', err.message);
      return res.status(500).json({ error: err.message });
    }

    // ✅ NORMALIZACIÓN
    const rowsNormalizadas = (rows || []).map(r => ({
      ...r,
      actividadId: r.actividadId === null ? 0 : r.actividadId
    }));

    console.log(`✅ Encontrados ${rowsNormalizadas.length} archivos para viaje ${viajeId}`);
    res.json(rowsNormalizadas);
  });
});

// ✅ AÑADIR al server.js - Endpoint que NO procese archivos

app.post('/archivos/buscar-coincidencias-metadatos', (req, res) => {
  try {
    const { viajePrevistoId, actividadId, nombreArchivo, fechaArchivo, horaArchivo } = req.body;

    console.log('\n🔍 =============== BUSCAR COINCIDENCIAS (SOLO METADATOS) ===============');
    console.log('📋 Datos recibidos:', { viajePrevistoId, actividadId, nombreArchivo, fechaArchivo, horaArchivo });

    // ✅ Función para extraer fecha y hora del nombre del archivo
    function parseDateFromFilename(filename) {
      const match = filename.match(/(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
      if (match) {
        const [_, y, m, d, h, min, s] = match;
        return {
          fecha: `${y}-${m}-${d}`,
          hora: `${h}:${min}:${s}`
        };
      }
      return null;
    }

    // ✅ Determinar fecha y hora a usar (IGUAL que antes pero sin archivo físico)
    let fechaUsar, horaUsar;

    // 1️⃣ Usar metadatos enviados por el frontend
    if (fechaArchivo && horaArchivo) {
      fechaUsar = fechaArchivo.split('T')[0];
      horaUsar = horaArchivo;
      console.log('📅 Usando fecha/hora del frontend:', fechaUsar, horaUsar);
    }
    // 2️⃣ Si no, parsear desde nombre del archivo
    else {
      const fechaFromName = parseDateFromFilename(nombreArchivo);
      if (fechaFromName) {
        fechaUsar = fechaFromName.fecha;
        horaUsar = fechaFromName.hora;
        console.log('📝 Usando fecha/hora del nombre del archivo:', fechaUsar, horaUsar);
      }
      // 3️⃣ Fallback a fecha actual
      else {
        const now = new Date();
        fechaUsar = now.toISOString().split('T')[0];
        horaUsar = now.toTimeString().split(' ')[0];
        console.log('🕐 Usando fecha/hora actual:', fechaUsar, horaUsar);
      }
    }

    const metadata = { fecha: fechaUsar, hora: horaUsar };

    // ✅ MISMA LÓGICA de búsqueda que en el endpoint original
    const query = `
      SELECT 
        a.id AS actividadId,
        a.nombre AS actividadNombre,
        a.descripcion AS actividadDescripcion,
        a.horaInicio,
        a.horaFin,
        i.id AS itinerarioId,
        i.fechaInicio,
        i.fechaFin,
        v.id AS viajeId,
        v.nombre AS nombreViaje,
        v.destino
      FROM actividades a
      JOIN ItinerarioGeneral i ON a.itinerarioId = i.id
      JOIN viajes v ON a.viajePrevistoId = v.id
      WHERE 
        DATE(?) BETWEEN DATE(i.fechaInicio) AND DATE(i.fechaFin)
        AND TIME(a.horaInicio) <= TIME(?)
        AND TIME(a.horaFin) >= TIME(?)
      ORDER BY a.horaInicio ASC
    `;

    db.all(query, [metadata.fecha, metadata.hora, metadata.hora], (err, actividades) => {
      if (err) {
        console.error('❌ Error en consulta de actividades:', err);
        return res.status(500).json({ error: err.message });
      }

      console.log(`✅ Encontradas ${actividades.length} actividades coincidentes`);

      // ✅ Obtener actividad actual si se proporciona ID
      let actividadActual = null;
      if (actividadId) {
        const queryActual = `
          SELECT 
            a.id AS actividadId, 
            a.nombre AS actividadNombre, 
            a.horaInicio, 
            a.horaFin,
            i.fechaInicio,
            i.fechaFin
          FROM actividades a
          JOIN ItinerarioGeneral i ON a.itinerarioId = i.id
          WHERE a.id = ?
        `;

        db.get(queryActual, [actividadId], (err, row) => {
          if (err) {
            console.error('❌ Error obteniendo actividad actual:', err);
            return res.json({
              metadata,
              actividadesCoincidentes: actividades || [],
              actividadActual: null
            });
          }

          // Validar fechas de la actividad actual
          if (row) {
            const fechaArchivo = new Date(`${metadata.fecha}T${metadata.hora}`);
            const fechaInicio = new Date(row.fechaInicio);
            const fechaFin = new Date(row.fechaFin);

            if (fechaArchivo >= fechaInicio && fechaArchivo <= fechaFin) {
              actividadActual = row;
              console.log('✅ Actividad actual válida:', row.actividadNombre);
            } else {
              console.log('❌ Actividad actual no coincide con fecha del archivo');
            }
          }

          res.json({
            metadata,
            actividadesCoincidentes: actividades || [],
            actividadActual
          });
        });
      } else {
        // Sin actividad actual especificada
        res.json({
          metadata,
          actividadesCoincidentes: actividades || [],
          actividadActual: null
        });
      }
    });

  } catch (error) {
    console.error('[buscar-coincidencias-metadatos] Error:', error);
    res.status(500).json({ error: "Error buscando coincidencias: " + error.message });
  }
});

// Ruta para buscar coincidencias de actividades por fecha/hora de archivo
app.post('/archivos/buscar-coincidencias', upload.single('archivo'), async (req, res) => {
  let archivoTemporal = null;

  try {
    archivoTemporal = req.file?.path; // Guardar ruta para limpieza posterior
    const { actividadId } = req.body;

    // 🔹 Función para extraer fecha y hora del nombre del archivo
    function parseDateFromFilename(filename) {
      const match = filename.match(/(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
      if (match) {
        const [_, y, m, d, h, min, s] = match;
        return {
          fecha: `${y}-${m}-${d}`,
          hora: `${h}:${min}:${s}`
        };
      }
      return null;
    }

    console.log('\n🔍 =============== BUSCAR COINCIDENCIAS ===============');

    // 🔹 Obtener metadatos del archivo
    let metadata = await getFileMetadata(req.file.path, req.file.mimetype);
    console.log('📅 Metadatos iniciales:', metadata);

    // 🔹 Determinar fecha y hora a usar
    let fechaUsar, horaUsar;

    // 1️⃣ Intentar usar EXIF si existe
    if (metadata.DateTimeOriginal) {
      const d = new Date(metadata.DateTimeOriginal * 1000); // EXIF usualmente en timestamp Unix
      fechaUsar = d.toISOString().split('T')[0];
      horaUsar = d.toTimeString().split(' ')[0];
      console.log('📸 Usando fecha/hora EXIF:', fechaUsar, horaUsar);
    }
    // 2️⃣ Si no hay EXIF, usar nombre del archivo
    else {
      const fechaFromName = parseDateFromFilename(req.file.originalname);
      if (fechaFromName) {
        fechaUsar = fechaFromName.fecha;
        horaUsar = fechaFromName.hora;
        console.log('⚠️ Usando fecha/hora del nombre del archivo:', fechaUsar, horaUsar);
      }
      // 3️⃣ Si no hay EXIF ni nombre, usar fecha/hora actual
      else {
        const now = new Date();
        fechaUsar = now.toISOString().split('T')[0];
        horaUsar = now.toTimeString().split(' ')[0];
        console.log('⚠️ Usando fecha/hora actual:', fechaUsar, horaUsar);
      }
    }

    metadata.fecha = fechaUsar;
    metadata.hora = horaUsar;

    console.log('📌 actividadId actual:', actividadId);

    // 🔹 Buscar actividades del mismo día y rango horario
    const query = `
      SELECT 
        a.id AS actividadId,
        a.nombre AS actividadNombre,
        a.descripcion AS actividadDescripcion,
        a.horaInicio,
        a.horaFin,
        i.id AS itinerarioId,
        i.fechaInicio,
        i.fechaFin,
        v.id AS viajeId,
        v.nombre AS nombreViaje,
        v.destino
      FROM actividades a
      JOIN ItinerarioGeneral i ON a.itinerarioId = i.id
      JOIN viajes v ON a.viajePrevistoId = v.id
      WHERE 
        DATE(?) BETWEEN DATE(i.fechaInicio) AND DATE(i.fechaFin)
        AND TIME(a.horaInicio) <= TIME(?)
        AND TIME(a.horaFin) >= TIME(?)
      ORDER BY a.horaInicio ASC
    `;

    const actividades = await new Promise((resolve, reject) => {
      db.all(query, [metadata.fecha, metadata.hora, metadata.hora], (err, rows) => {
        if (err) return reject(err);
        console.log(`✅ Encontradas ${rows.length} actividades coincidentes:`);
        rows.forEach(r => console.log(`  - ${r.actividadNombre} (${r.horaInicio}-${r.horaFin})`));
        resolve(rows);
      });
    });

    // 🔹 Obtener actividad actual solo por ID
    let actividadActual = null;
    if (actividadId) {
      actividadActual = await new Promise(resolve => {
        const queryActual = `
          SELECT 
            a.id AS actividadId, 
            a.nombre AS actividadNombre, 
            a.horaInicio, 
            a.horaFin,
            i.fechaInicio,
            i.fechaFin
          FROM actividades a
          JOIN ItinerarioGeneral i ON a.itinerarioId = i.id
          WHERE a.id = ?
        `;
        db.get(queryActual, [actividadId], (err, row) => {
          if (err) {
            console.error('❌ Error obteniendo actividad actual:', err);
            return resolve(null);
          }

          const fechaArchivo = new Date(`${metadata.fecha}T${metadata.hora}`);
          const fechaInicio = new Date(row.fechaInicio);
          const fechaFin = new Date(row.fechaFin);

          if (row && fechaArchivo >= fechaInicio && fechaArchivo <= fechaFin) {
            resolve(row);
          } else {
            resolve(null);
          }
        });
      });
    }

    if (actividadActual) {
      console.log('📌 Actividad actual válida:', actividadActual.actividadNombre, `(${actividadActual.fechaInicio} → ${actividadActual.fechaFin})`);
    } else {
      console.log('❌ Actividad actual no coincide con fecha del archivo');
    }

    res.json({
      metadata,
      actividadesCoincidentes: actividades || [],
      actividadActual
    });

  } catch (error) {
    console.error('[buscar-coincidencias] Error:', error);
    res.status(500).json({ error: "Error buscando coincidencias: " + error.message });
  } finally {
    // ✅ LIMPIEZA IMPORTANTE: Eliminar archivo temporal
    if (archivoTemporal) {
      try {
        const fs = require('fs');
        if (fs.existsSync(archivoTemporal)) {
          fs.unlinkSync(archivoTemporal);
          console.log(`🗑️ Archivo temporal eliminado: ${archivoTemporal}`);
        }
      } catch (cleanupError) {
        console.error('❌ Error eliminando archivo temporal:', cleanupError);
      }
    }
  }
});






// 2️⃣ GET archivo individual por ID
app.get('/archivos/:id', (req, res) => {
  db.get('SELECT * FROM archivos WHERE id = ?', [req.params.id], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!row) return res.status(404).json({ error: 'Archivo no encontrado' });
    res.json(row);
  });
});

app.post('/archivos', async (req, res) => {
  // ✅ AÑADIR fechaCreacion aquí también
  const {
    actividadId, tipo, nombreArchivo, rutaArchivo, descripcion,
    horaCaptura, version, geolocalizacion, metadatos, fechaCreacion
  } = req.body;

  console.log('📝 Creando archivo individual con fechaCreacion:', fechaCreacion);

  // ✅ NORMALIZACIÓN: Tratar "0" o 0 como NULL
  const actId = (actividadId !== undefined && actividadId !== null && actividadId !== "0" && actividadId !== 0) ? actividadId : null;

  // Log de geolocalizacion y metadatos recibidos
  console.log('🐾 Geolocalización recibida para guardar:', geolocalizacion);
  console.log('🐾 Metadatos recibidos para guardar:', metadatos ? (typeof metadatos === 'string' ? metadatos.substring(0, 500) : JSON.stringify(metadatos).substring(0, 500)) : null);

  // ✅ DETERMINAR FECHA DE CREACIÓN
  const fechaFinal = fechaCreacion ? new Date(fechaCreacion).toISOString() : new Date().toISOString();

  try {
    // FIX DUPLICADOS 2026 — Inserción idempotente con ON CONFLICT
    const result = await dbQuery.run(
      `INSERT INTO archivos 
      (actividadId, tipo, nombreArchivo, rutaArchivo, descripcion, horaCaptura, version, geolocalizacion, metadatos, fechaCreacion)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(actividadId, nombreArchivo) DO NOTHING`,
      [
        actId, tipo, nombreArchivo, rutaArchivo,
        descripcion || null, horaCaptura || null, version || 1,
        geolocalizacion || null, metadatos || null, fechaFinal
      ]
    );

    // FIX DUPLICADOS 2026 — Detectar si fue duplicado
    if (result.changes === 0) {
      console.log(`⚠️ [DUPLICADO] Archivo "${nombreArchivo}" ya existe en actividad ${actId}, ignorado.`);
      res.status(200).json({ id: null, duplicado: true, mensaje: 'Archivo ya existe en esta actividad' });
    } else {
      console.log('✅ Archivo creado con ID:', result.lastID, 'y fechaCreacion:', fechaFinal);
      res.status(201).json({ id: result.lastID, fechaCreacion: fechaFinal });
    }
  } catch (err) {
    console.error('❌ Error creando archivo:', err);
    res.status(500).json({ error: err.message });
  }
});


app.put('/archivos/:id/archivo', upload.single('archivo'), async (req, res) => {
  const id = req.params.id;
  const archivo = req.file;
  const { actividadId, tipo, descripcion, horaCaptura, version, geolocalizacion, metadatos } = req.body;

  if (!archivo) {
    return res.status(400).json({ error: 'No se envió archivo para actualizar' });
  }

  console.log('🐾 Actualizando archivo con geolocalizacion:', geolocalizacion);
  console.log('🐾 Actualizando archivo con metadatos:', metadatos ? (typeof metadatos === 'string' ? metadatos.substring(0, 500) : JSON.stringify(metadatos).substring(0, 500)) : null);

  const campos = ['rutaArchivo = ?', 'nombreArchivo = ?'];
  const valores = [archivo.path, archivo.originalname];

  if (actividadId !== undefined) {
    campos.push('actividadId = ?');
    const actId = (actividadId !== null && actividadId !== "0" && actividadId !== 0) ? actividadId : null;
    valores.push(actId);
  }
  if (tipo !== undefined) { campos.push('tipo = ?'); valores.push(tipo); }
  if (descripcion !== undefined) { campos.push('descripcion = ?'); valores.push(descripcion); }
  if (horaCaptura !== undefined) { campos.push('horaCaptura = ?'); valores.push(horaCaptura); }
  if (version !== undefined) { campos.push('version = ?'); valores.push(version); }
  if (geolocalizacion !== undefined) { campos.push('geolocalizacion = ?'); valores.push(geolocalizacion); }
  if (metadatos !== undefined) { campos.push('metadatos = ?'); valores.push(metadatos); }

  campos.push("fechaActualizacion = datetime('now')");
  campos.push("transcripcion_raw = NULL"); // Invalidad transcripción si cambia el archivo
  valores.push(id);

  try {
    const sql = `UPDATE archivos SET ${campos.join(', ')} WHERE id = ?`;
    const result = await dbQuery.run(sql, valores);
    res.json({ updated: result.changes });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 🖼️ Sustituye la imagen de un archivo por una versión mejorada, CONSERVANDO el original
// en disco para poder volver a él (POST /archivos/:id/restaurar-original).
app.post('/archivos/:id/reemplazar-imagen', upload.single('archivo'), async (req, res) => {
  const id = req.params.id;
  const nuevo = req.file;
  if (!nuevo) return res.status(400).json({ error: 'No se envió la imagen mejorada' });

  const borrarNuevo = () => { try { fs.unlinkSync(path.join(uploadsPath, nuevo.filename)); } catch (e) { /* ignorar */ } };

  try {
    const fila = await dbQuery.get('SELECT id, rutaArchivo, metadatos, tipo FROM archivos WHERE id = ?', [id]);
    if (!fila) { borrarNuevo(); return res.status(404).json({ error: 'Archivo no encontrado' }); }
    if (fila.tipo !== 'foto' && fila.tipo !== 'imagen') { borrarNuevo(); return res.status(400).json({ error: 'Solo se pueden reemplazar fotos' }); }

    let meta = {};
    try { meta = JSON.parse(fila.metadatos || '{}') || {}; } catch (e) { meta = {}; }
    // Si ya había una mejora anterior se conserva la primera ruta original
    const respaldo = meta._respaldo_original || fila.rutaArchivo;
    const mejoradaAnterior = meta._respaldo_original ? fila.rutaArchivo : null;
    meta._respaldo_original = respaldo;

    await dbQuery.run(
      "UPDATE archivos SET rutaArchivo = ?, metadatos = ?, fechaActualizacion = datetime('now') WHERE id = ?",
      [nuevo.filename, JSON.stringify(meta), id]
    );

    // La mejora anterior (no el original) ya no hace falta
    if (mejoradaAnterior && mejoradaAnterior !== respaldo) {
      try { fs.unlinkSync(path.join(uploadsPath, String(mejoradaAnterior).replace(/^uploads[\\\/]/, ''))); } catch (e) { /* ignorar */ }
    }

    res.json({ ok: true, rutaArchivo: nuevo.filename, metadatos: JSON.stringify(meta) });
  } catch (err) {
    borrarNuevo();
    res.status(500).json({ error: err.message });
  }
});

// ↩️ Vuelve a la foto original guardada antes de reemplazarla por la mejorada
app.post('/archivos/:id/restaurar-original', async (req, res) => {
  const id = req.params.id;
  try {
    const fila = await dbQuery.get('SELECT id, rutaArchivo, metadatos FROM archivos WHERE id = ?', [id]);
    if (!fila) return res.status(404).json({ error: 'Archivo no encontrado' });

    let meta = {};
    try { meta = JSON.parse(fila.metadatos || '{}') || {}; } catch (e) { meta = {}; }
    const original = meta._respaldo_original;
    if (!original) return res.status(400).json({ error: 'Este archivo no tiene un original guardado' });

    const rutaOriginal = path.join(uploadsPath, String(original).replace(/^uploads[\\\/]/, ''));
    if (!fs.existsSync(rutaOriginal)) return res.status(410).json({ error: 'El archivo original ya no existe en el servidor' });

    const mejorada = fila.rutaArchivo;
    delete meta._respaldo_original;
    await dbQuery.run(
      "UPDATE archivos SET rutaArchivo = ?, metadatos = ?, fechaActualizacion = datetime('now') WHERE id = ?",
      [original, JSON.stringify(meta), id]
    );
    if (mejorada && mejorada !== original) {
      try { fs.unlinkSync(path.join(uploadsPath, String(mejorada).replace(/^uploads[\\\/]/, ''))); } catch (e) { /* ignorar */ }
    }
    res.json({ ok: true, rutaArchivo: original, metadatos: JSON.stringify(meta) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/archivos/:id', async (req, res) => {
  const id = req.params.id;
  const { actividadId, tipo, nombreArchivo, descripcion, horaCaptura, version, geolocalizacion, metadatos, fechaCreacion } = req.body;

  // Logs para ver datos antes de actualizar
  console.log('🐾 Actualizando archivo con geolocalizacion:', geolocalizacion);
  console.log('🐾 Actualizando archivo con metadatos:', metadatos ? (typeof metadatos === 'string' ? metadatos.substring(0, 500) : JSON.stringify(metadatos).substring(0, 500)) : null);

  const campos = [];
  const valores = [];

  if (actividadId !== undefined) {
    campos.push('actividadId = ?');
    const actId = (actividadId !== null && actividadId !== "0" && actividadId !== 0) ? actividadId : null;
    valores.push(actId);
  }
  if (tipo !== undefined) { campos.push('tipo = ?'); valores.push(tipo); }
  if (nombreArchivo !== undefined) { campos.push('nombreArchivo = ?'); valores.push(nombreArchivo); }
  if (descripcion !== undefined) { campos.push('descripcion = ?'); valores.push(descripcion); }
  if (horaCaptura !== undefined) { campos.push('horaCaptura = ?'); valores.push(horaCaptura); }
  if (version !== undefined) { campos.push('version = ?'); valores.push(version); }
  if (geolocalizacion !== undefined) { campos.push('geolocalizacion = ?'); valores.push(geolocalizacion); }
  if (metadatos !== undefined) { campos.push('metadatos = ?'); valores.push(metadatos); }
  if (fechaCreacion !== undefined) { campos.push('fechaCreacion = ?'); valores.push(fechaCreacion); }
  if (req.body.seleccionado_video !== undefined) { campos.push('seleccionado_video = ?'); valores.push(req.body.seleccionado_video ? 1 : 0); }

  campos.push("fechaActualizacion = datetime('now')");
  campos.push("transcripcion_raw = NULL"); // Invalidad transcripción en actualización de metadatos
  valores.push(id);

  const sql = `UPDATE archivos SET ${campos.join(', ')} WHERE id = ?`;

  console.log('📝 Ejecutando UPDATE con:', { sql, valores }); // Debug

  try {
    const result = await dbQuery.run(sql, valores);
    console.log('✅ Resultado UPDATE:', { changes: result.changes });

    if (result.changes === 0) {
      console.warn('⚠️ No se actualizó ningún registro. Posibles causas: ID no existe o datos idénticos.');
    }

    res.json({
      updated: result.changes,
      id: id,
      cambiosRealizados: campos.filter(c => !c.includes('fechaActualizacion'))
    });
  } catch (err) {
    console.error('❌ Error en UPDATE:', err);
    res.status(500).json({ error: err.message });
  }
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SELECCIÓN DE FOTOS PARA VÍDEO Y RECORRIDO
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
app.patch('/archivos/:id/toggle-seleccion-video', cors(), async (req, res) => {
  const { id } = req.params;
  try {
    const row = await dbQuery.get('SELECT seleccionado_video FROM archivos WHERE id = ?', [id]);
    if (!row) {
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }
    const nuevoEstado = row.seleccionado_video === 1 ? 0 : 1;
    await dbQuery.run('UPDATE archivos SET seleccionado_video = ? WHERE id = ?', [nuevoEstado, id]);
    res.json({ id: parseInt(id, 10), seleccionado_video: nuevoEstado });
  } catch (error) {
    console.error('Error al alternar selección para vídeo:', error);
    res.status(500).json({ error: 'Error en base de datos' });
  }
});

app.post('/archivos/batch-seleccion-video', cors(), async (req, res) => {
  const { ids, estado } = req.body; // ids: number[], estado: 0 | 1
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'ids debe ser un array no vacío' });
  }
  try {
    const valEstado = estado ? 1 : 0;
    const placeholders = ids.map(() => '?').join(',');
    await dbQuery.run(`UPDATE archivos SET seleccionado_video = ? WHERE id IN (${placeholders})`, [valEstado, ...ids]);
    res.json({ ok: true, count: ids.length, estado: valEstado });
  } catch (error) {
    console.error('Error en batch selección para vídeo:', error);
    res.status(500).json({ error: error.message });
  }
});


app.post('/archivos/actualizar-descripciones-masivas', async (req, res) => {
  const { items } = req.body;
  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'No se enviaron elementos para actualizar' });
  }

  try {
    let actualizados = 0;
    for (const item of items) {
      if (item.id && item.descripcion !== undefined) {
        const result = await dbQuery.run(
          `UPDATE archivos SET descripcion = ?, fechaActualizacion = datetime('now') WHERE id = ?`,
          [item.descripcion, item.id]
        );
        actualizados += result.changes;
      } else if (item.nombreArchivo && item.descripcion !== undefined) {
        const result = await dbQuery.run(
          `UPDATE archivos SET descripcion = ?, fechaActualizacion = datetime('now') WHERE nombreArchivo = ?`,
          [item.descripcion, item.nombreArchivo]
        );
        actualizados += result.changes;
      }
    }
    console.log(`✅ [DESC MASIVAS] ${actualizados} descripciones actualizadas correctamente.`);
    res.json({ actualizados });
  } catch (error) {
    console.error('❌ Error en actualización masiva de descripciones:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==============================================================================
// ENDPOINTS DE ANÁLISIS VISUAL CON GEMINI Y STREAMING SSE
// ==============================================================================
const analizadorFotosIA = require('./backend-services/analizador-fotos-ia.service');

app.post('/api/actividades/:actividadId/analizar-fotos-ia', async (req, res) => {
  const { actividadId } = req.params;
  const { apiKey, modo, contextoViajeros } = req.body || {};

  try {
    const archivos = await dbQuery.all(
      `SELECT * FROM archivos WHERE actividadId = ? ORDER BY id ASC`,
      [actividadId]
    );

    if (!archivos || archivos.length === 0) {
      return res.status(404).json({ error: 'No se encontraron fotos en esta actividad para analizar.' });
    }

    const job = analizadorFotosIA.iniciarJob({
      actividadId,
      archivos,
      uploadsDir: uploadsPath,
      apiKey: apiKey || process.env.GEMINI_API_KEY,
      modo: modo || 'testigo',
      contextoViajeros: contextoViajeros || null
    });

    console.log(`🚀 [ANALISIS IA] Iniciado Job ${job.id} (Modo: ${job.modo}) para actividad ${actividadId} (${archivos.length} archivos)`);
    res.status(202).json({
      jobId: job.id,
      modo: job.modo,
      totalArchivos: job.totalArchivos,
      mensaje: `Análisis con IA (${job.modo}) iniciado en segundo plano`
    });
  } catch (error) {
    console.error('❌ Error iniciando análisis con IA:', error);
    res.status(500).json({ error: error.message });
  }
});

// Canal de streaming Server-Sent Events (SSE)
app.get('/api/jobs/:jobId/stream', (req, res) => {
  const { jobId } = req.params;
  analizadorFotosIA.suscribirStream(jobId, res);
});

// Cancelar un job en ejecución
app.post('/api/jobs/:jobId/cancelar', (req, res) => {
  const { jobId } = req.params;
  const cancelado = analizadorFotosIA.cancelarJob(jobId);
  res.json({ cancelado });
});

app.post('/archivos/subir', upload.array('archivos'), async (req, res) => {
  const { actividadId, tipo, descripcion, horaCaptura, geolocalizacion, fechaCreacion, actividadesCoincidentes, actividadSeleccionada } = req.body;
  const archivos = req.files;

  console.log('\n🚀 =============== NUEVA SUBIDA DE ARCHIVOS ===============');
  console.log('📦 Datos recibidos del frontend:');
  console.log('  - actividadId:', actividadId);
  console.log('  - actividadSeleccionada:', actividadSeleccionada);
  console.log('  - tipo:', tipo);
  console.log('  - descripcion:', descripcion);
  console.log('  - horaCaptura:', horaCaptura);
  console.log('  - fechaCreacion:', fechaCreacion);
  console.log('  - geolocalizacion:', geolocalizacion);
  console.log('  - archivos recibidos:', archivos?.length || 0);

  if (!archivos?.length) {
    console.log('❌ No se subieron archivos');
    return res.status(400).json({ error: 'No se subieron archivos' });
  }

  function extraerCoordendasGPS(exifTags) {
    try {
      console.log('🔍 Extrayendo coordenadas GPS de EXIF...');
      const { GPSLatitude, GPSLongitude, GPSLatitudeRef, GPSLongitudeRef, GPSAltitude } = exifTags;
      console.log('  - GPSLatitude:', GPSLatitude);
      console.log('  - GPSLongitude:', GPSLongitude);
      console.log('  - GPSLatitudeRef:', GPSLatitudeRef);
      console.log('  - GPSLongitudeRef:', GPSLongitudeRef);
      console.log('  - GPSAltitude:', GPSAltitude);
      if (!GPSLatitude || !GPSLongitude) {
        console.log('⚠️ GPSLatitude o GPSLongitude no están disponibles');
        return null;
      }

      let lat = convertirADecimal(GPSLatitude);
      let lng = convertirADecimal(GPSLongitude);

      console.log(`  - Convertido a decimal lat: ${lat}, lng: ${lng}`);

      if (GPSLatitudeRef?.toLowerCase() === 's') lat = -lat;
      if (GPSLongitudeRef?.toLowerCase() === 'w') lng = -lng;

      const coordenadas = { latitud: lat, longitud: lng, altitud: GPSAltitude || null };
      console.log('🌍 Coordenadas GPS extraídas y corregidas:', coordenadas);
      return JSON.stringify(coordenadas);
    } catch (error) {
      console.error('❌ Error extrayendo GPS:', error);
      return null;
    }
  }

  function convertirADecimal(coordenada) {
    if (typeof coordenada === 'number') return coordenada;
    if (Array.isArray(coordenada) && coordenada.length >= 2) {
      const grados = coordenada[0] || 0;
      const minutos = coordenada[1] || 0;
      const segundos = coordenada[2] || 0;
      const resultado = grados + minutos / 60 + segundos / 3600;
      console.log(`     - Convertir DMS a decimal: ${grados}° ${minutos}' ${segundos}" = ${resultado}`);
      return resultado;
    }
    return coordenada;
  }

  const resultados = [];
  let insertados = 0;  // FIX DUPLICADOS 2026
  let duplicados = 0;  // FIX DUPLICADOS 2026

  for (const archivo of archivos) {
    try {
      console.log(`\n📁 Procesando archivo: ${archivo.originalname}`);

      let metadatos = {};
      let horaExif = null;
      let geolocalizacionExif = null;

      if (['image/jpeg', 'image/tiff'].includes(archivo.mimetype)) {
        console.log(`  - Leyendo buffer EXIF de ${archivo.originalname}...`);
        const buffer = fs.readFileSync(archivo.path);
        const parser = ExifParser.create(buffer);
        const exifData = parser.parse();
        console.log(`  - Metadata EXIF capturada:`, Object.keys(exifData.tags).length, 'propiedades');

        if (exifData.tags?.DateTimeOriginal) {
          const dt = exifData.tags.DateTimeOriginal;
          if (typeof dt === 'number') horaExif = new Date(dt * 1000).toISOString();
          else if (typeof dt === 'string') {
            const dateStr = dt.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3').replace(' ', 'T');
            horaExif = new Date(dateStr).toISOString();
          } else if (dt instanceof Date) horaExif = dt.toISOString();
          else horaExif = null;
          console.log('  - Fecha original EXIF:', horaExif);
        }

        metadatos = exifData.tags || {};
        geolocalizacionExif = extraerCoordendasGPS(exifData.tags || {});
        if (geolocalizacionExif) console.log('  - GPS encontrado en EXIF del archivo:', archivo.originalname);
      }

      // ✨ NUEVA LÓGICA: Extraer fecha del nombre del archivo
      let fechaCreacionFinal;
      if (fechaCreacion) {
        fechaCreacionFinal = new Date(fechaCreacion).toISOString();
        console.log('✅ Usando fechaCreacion del frontend:', fechaCreacionFinal);
      } else if (horaExif) {
        fechaCreacionFinal = horaExif;
        console.log('📷 Usando fecha EXIF como fallback:', fechaCreacionFinal);
      } else {
        // 🔹 NUEVO: Extraer fecha del nombre del archivo
        // Formatos esperados:
        // 1. "JPEG_20251026_150505_1761495343318.jpg" (YYYYMMDD_HHMMSS)
        // 2. "Recorrido_26_10_1761495343318" (DD_MM_timestamp)
        const matchFormato1 = archivo.originalname.match(/(\d{4})(\d{2})(\d{2})_?(\d{2})(\d{2})(\d{2})/);
        const matchFormato2 = archivo.originalname.match(/(\d{2})_(\d{2})_(\d+)/);

        if (matchFormato1) {
          const [_, y, m, d, h, min, s] = matchFormato1;
          fechaCreacionFinal = new Date(`${y}-${m}-${d}T${h}:${min}:${s}`).toISOString();
          console.log('📝 ✅ Fecha extraída del nombre (formato YYYYMMDD_HHMMSS):', fechaCreacionFinal);
          console.log('   Nombre archivo:', archivo.originalname);
        } else if (matchFormato2) {
          const [_, d, m, timestamp] = matchFormato2;
          // Asumir año 2025 si no está en el nombre
          const hoy = new Date();
          const año = hoy.getFullYear();
          fechaCreacionFinal = new Date(`${año}-${m}-${d}T12:00:00`).toISOString();
          console.log('📝 ✅ Fecha extraída del nombre (formato DD_MM_timestamp):', fechaCreacionFinal);
          console.log('   Nombre archivo:', archivo.originalname);
        } else {
          // Último recurso: usar fecha actual
          fechaCreacionFinal = new Date().toISOString();
          console.log('🕐 ⚠️ No se pudo extraer fecha del archivo, usando fecha actual:', fechaCreacionFinal);
          console.log('   Nombre archivo:', archivo.originalname);
        }
      }

      let geolocalizacionFinal;
      if (geolocalizacionExif) {
        geolocalizacionFinal = geolocalizacionExif;
        console.log('🌍 Usando geolocalización de EXIF');
      } else if (geolocalizacion) {
        geolocalizacionFinal = geolocalizacion;
        console.log('📱 Usando geolocalización del frontend');
      } else {
        geolocalizacionFinal = null;
        console.log('❌ No hay datos de geolocalización disponibles');
      }

      let actividadFinal = null;

      // ✅ NORMALIZACIÓN: Tratar "0" o 0 del frontend como NULL (sin asignación)
      const inputActividadId = (actividadId !== undefined && actividadId !== null && actividadId !== "0" && actividadId !== 0) ? actividadId : null;
      const inputActividadSeleccionada = (actividadSeleccionada !== undefined && actividadSeleccionada !== null && actividadSeleccionada !== "0" && actividadSeleccionada !== 0) ? actividadSeleccionada : null;

      if (inputActividadId) {
        actividadFinal = inputActividadId;
        console.log(`📌 Asignando archivo a actividadId del frontend: ${actividadFinal}`);
        console.log('📝 Usuario NO seleccionó actividad manualmente, se usa actividadId por defecto');
      } else if (inputActividadSeleccionada) {
        actividadFinal = inputActividadSeleccionada;
        console.log(`📌 Asignando archivo a actividadSeleccionada enviada por frontend: ${actividadFinal}`);
        console.log('📝 Usuario SÍ seleccionó actividad manualmente');
      } else {
        if (!actividadesCoincidentes?.length) {
          console.log(`❌ No hay coincidencias para asignar automáticamente, se guardará sin asignar.`);
          actividadFinal = null;
        } else if (actividadesCoincidentes.length === 1) {
          actividadFinal = actividadesCoincidentes[0].actividadId;
          console.log(`📌 Asignando archivo automáticamente a la única actividad encontrada: ${actividadFinal}`);
          console.log('📝 Usuario NO seleccionó actividad manualmente, se asignó automáticamente');
        } else {
          console.log(`⚠️ Varias coincidencias encontradas, selección necesaria`);
          resultados.push({
            nombre: archivo.originalname,
            estado: 'seleccion-necesaria',
            actividadesCoincidentes
          });
          continue;
        }
      }

      console.log('🐾 Geolocalización que se va a guardar (string JSON con coordenadas):', geolocalizacionFinal);
      console.log('🐾 Metadatos completos que se va a guardar:', JSON.stringify(metadatos).substring(0, 500));

      // FIX DUPLICADOS 2026 — Inserción idempotente con ON CONFLICT
      const result = await dbQuery.run(
        `INSERT INTO archivos 
          (actividadId, tipo, nombreArchivo, rutaArchivo, descripcion, horaCaptura, geolocalizacion, metadatos, fechaCreacion) 
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(actividadId, nombreArchivo) DO NOTHING`,
        [
          actividadFinal,
          tipo || archivo.mimetype.split('/')[0],
          archivo.originalname,
          archivo.filename,
          descripcion || '',
          horaCaptura || horaExif || extraerHoraCapturaLocal(fechaCreacionFinal, archivo.originalname),
          geolocalizacionFinal,
          JSON.stringify(metadatos),
          fechaCreacionFinal
        ]
      );

      // FIX DUPLICADOS 2026 — Detectar duplicado y limpiar archivo huérfano
      if (result.changes === 0) {
        console.log(`⚠️ [DUPLICADO] ${archivo.originalname} ya existe en actividad ${actividadFinal}, ignorado.`);
        // Limpiar archivo físico huérfano (multer ya lo guardó en disco)
        try { fs.unlinkSync(path.join(uploadsPath, archivo.filename)); } catch (e) { /* ignorar */ }
        duplicados++;
        resultados.push({
          nombre: archivo.originalname,
          estado: 'duplicado',
          actividadId: actividadFinal || 0,
          mensaje: 'Archivo ya existe en esta actividad'
        });
      } else {
        console.log(`✅ Archivo guardado con ID: ${result.lastID} y actividadId: ${actividadFinal}`);

        // ✨ NUEVO: Si es vídeo, generar miniatura
        if (tipo === 'video' || archivo.mimetype.startsWith('video/')) {
          generarMiniaturaVideo(result.lastID, path.join(uploadsPath, archivo.filename), (thumbPath) => {
            if (thumbPath) {
              db.run("UPDATE archivos SET urlPoster = ? WHERE id = ?", [thumbPath, result.lastID]);
            }
          });
        }

        insertados++;
        resultados.push({
          id: result.lastID,
          nombre: archivo.originalname,
          estado: 'subido',
          actividadId: actividadFinal || 0,
          fechaCreacion: fechaCreacionFinal,
          geolocalizacion: geolocalizacionFinal,
          metadatos: Object.keys(metadatos).length > 0 ? metadatos : null
        });
      }

    } catch (error) {
      console.error(`❌ Error procesando ${archivo?.originalname}:`, error);
      resultados.push({
        nombre: archivo?.originalname || 'desconocido',
        estado: 'error',
        error: error.message
      });
    }
  }

  // FIX DUPLICADOS 2026 — Respuesta enriquecida con conteo de duplicados
  console.log(`\n🏁 Subida completada. Insertados: ${insertados}, Duplicados: ${duplicados}, Total procesados: ${resultados.length}`);
  console.log('🔍 Detalle de resultados:', resultados);
  res.status(201).json({
    success: true,
    insertados,
    duplicados,
    archivos: resultados
  });
});




// 7️⃣ DELETE archivo
app.delete('/archivos/:id', async (req, res) => {
  const id = req.params.id;

  try {
    console.log(`🗑️ Eliminando archivo ${id}...`);

    // 1. Obtener archivo principal
    const archivo = await dbQuery.get('SELECT rutaArchivo FROM archivos WHERE id = ?', [id]);

    if (!archivo) {
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }

    // 2. Obtener y eliminar archivos asociados (físicos)
    const asociados = await dbQuery.all('SELECT rutaArchivo FROM archivos_asociados WHERE archivoPrincipalId = ?', [id]);

    for (const row of asociados) {
      try {
        const fullPath = path.isAbsolute(row.rutaArchivo) ? row.rutaArchivo : path.join(uploadsPath, row.rutaArchivo);
        if (fs.existsSync(fullPath)) {
          fs.unlinkSync(fullPath);
          console.log(`  ✅ Archivo asociado físico eliminado: ${fullPath}`);
        }
      } catch (e) {
        console.warn(`  ⚠️ No se pudo eliminar asociado: ${row.rutaArchivo}`, e.message);
      }
    }

    // 3. Eliminar registros de asociados en BD
    await dbQuery.run('DELETE FROM archivos_asociados WHERE archivoPrincipalId = ?', [id]);

    // 4. Eliminar archivo físico principal
    try {
      const fullPath = path.isAbsolute(archivo.rutaArchivo) ? archivo.rutaArchivo : path.join(uploadsPath, archivo.rutaArchivo);
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath);
        console.log(`  ✅ Archivo físico principal eliminado: ${fullPath}`);
      }
    } catch (e) {
      console.warn(`  ⚠️ No se pudo eliminar archivo físico principal: ${archivo.rutaArchivo}`, e.message);
    }

    // 5. Eliminar registro principal en BD
    await dbQuery.run('DELETE FROM archivos WHERE id = ?', [id]);

    res.json({
      success: true,
      mensaje: `Archivo ${id} eliminado`,
      archivoFisico: archivo.rutaArchivo
    });

  } catch (error) {
    console.error(`❌ Error eliminando archivo: ${error.message}`);
    res.status(500).json({ error: error.message });
  }
});

// ----------------------------------------
// 8️⃣ GET descargar archivo
// ----------------------------------------
// 8️⃣ GET descargar archivo
app.get('/archivos/:id/descargar', (req, res) => {
  const { id } = req.params;

  console.log('📥 Descargando archivo ID:', id);

  db.get('SELECT rutaArchivo, nombreArchivo FROM archivos WHERE id = ?', [id], (err, row) => {
    if (err) {
      console.error('❌ Error BD:', err.message);
      return res.status(500).json({ error: err.message });
    }

    if (!row) {
      console.error('❌ Archivo no encontrado:', id);
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }

    console.log('🔍 rutaArchivo en BD:', row.rutaArchivo);

    let filePath;

    // 1️⃣ Si es ruta absoluta, úsala directamente
    if (path.isAbsolute(row.rutaArchivo)) {
      filePath = row.rutaArchivo;
    }
    // 2️⃣ Si ya empieza con "uploads/", quítalo y usa uploadsPath
    else if (row.rutaArchivo.startsWith('uploads/') || row.rutaArchivo.startsWith('uploads\\')) {
      // Quitar "uploads/" del inicio
      const fileName = row.rutaArchivo.replace(/^uploads[\/\\]/, '');
      filePath = path.join(uploadsPath, fileName);
    }
    // 3️⃣ En cualquier otro caso, añade uploadsPath
    else {
      filePath = path.join(uploadsPath, row.rutaArchivo);
    }

    console.log('📁 Ruta completa calculada:', filePath);

    if (!fs.existsSync(filePath)) {
      console.error('❌ Archivo físico no existe:', filePath);
      return res.status(404).json({ error: 'Archivo físico no encontrado' });
    }

    console.log('✅ Descargando:', row.nombreArchivo);
    res.download(filePath, row.nombreArchivo);
  });
});

// ----------------------------------------
// NUEVO: Procesamiento masivo de geolocalización EXIF
// ----------------------------------------

console.log('🌍 Registrando endpoint de procesamiento masivo GPS...');

app.post('/archivos/procesar-geolocalizacion-masiva', async (req, res) => {
  console.log('\n🌍 =============== PROCESAMIENTO MASIVO DE GEOLOCALIZACIÓN ===============');

  try {
    // 1️⃣ Obtener todos los archivos de tipo foto/imagen
    const archivos = await dbQuery.all(
      `SELECT id, nombreArchivo, rutaArchivo, geolocalizacion, tipo 
       FROM archivos 
       WHERE tipo IN ('foto', 'imagen')
       ORDER BY id`,
      []
    );

    console.log(`📊 Total de archivos a procesar: ${archivos.length}`);

    const resultados = {
      total: archivos.length,
      procesados: 0,
      actualizados: 0,
      sinGPS: 0,
      errores: 0,
      detalles: []
    };

    // 2️⃣ Procesar cada archivo
    for (const archivo of archivos) {
      try {
        console.log(`\n📁 [${resultados.procesados + 1}/${archivos.length}] ${archivo.nombreArchivo}`);

        // Verificar que el archivo físico existe
        const fullPath = path.isAbsolute(archivo.rutaArchivo) ? archivo.rutaArchivo : path.join(uploadsPath, archivo.rutaArchivo);
        if (!fs.existsSync(fullPath)) {
          console.warn(`⚠️ Archivo físico no existe: ${fullPath}`);
          resultados.errores++;
          resultados.detalles.push({
            id: archivo.id,
            nombre: archivo.nombreArchivo,
            estado: 'error',
            mensaje: 'Archivo físico no encontrado'
          });
          resultados.procesados++;
          continue;
        }

        // 3️⃣ Leer metadatos EXIF
        const buffer = fs.readFileSync(fullPath);
        const parser = ExifParser.create(buffer);
        const exifData = parser.parse();
        const tags = exifData.tags || {};

        // 4️⃣ Extraer SOLO los campos GPS necesarios
        const gpsLat = tags.GPSLatitude;
        const gpsLng = tags.GPSLongitude;
        const gpsLatRef = tags.GPSLatitudeRef;
        const gpsLngRef = tags.GPSLongitudeRef;
        const gpsAlt = tags.GPSAltitude;

        console.log(`🔍 GPS raw:`, {
          lat: gpsLat,
          lng: gpsLng,
          latRef: gpsLatRef,
          lngRef: gpsLngRef
        });

        // 5️⃣ VALIDACIÓN 1: Verificar que existen y no son null
        if (!gpsLat || !gpsLng || gpsLat === null || gpsLng === null) {
          console.log(`❌ GPS no disponible o null`);
          resultados.sinGPS++;
          resultados.detalles.push({
            id: archivo.id,
            nombre: archivo.nombreArchivo,
            estado: 'sin-gps',
            mensaje: 'No tiene datos GPS en EXIF'
          });
          resultados.procesados++;
          continue;
        }

        // 6️⃣ VALIDACIÓN 2: Si es array, verificar que no esté vacío o lleno de nulls
        if (Array.isArray(gpsLat)) {
          const tieneValoresValidos = gpsLat.some(v => v !== null && v !== undefined && !isNaN(v));
          if (!tieneValoresValidos) {
            console.log(`❌ GPS array vacío o con nulls`);
            resultados.sinGPS++;
            resultados.detalles.push({
              id: archivo.id,
              nombre: archivo.nombreArchivo,
              estado: 'sin-gps',
              mensaje: 'GPS array sin valores válidos'
            });
            resultados.procesados++;
            continue;
          }
        }

        if (Array.isArray(gpsLng)) {
          const tieneValoresValidos = gpsLng.some(v => v !== null && v !== undefined && !isNaN(v));
          if (!tieneValoresValidos) {
            console.log(`❌ GPS array vacío o con nulls`);
            resultados.sinGPS++;
            resultados.detalles.push({
              id: archivo.id,
              nombre: archivo.nombreArchivo,
              estado: 'sin-gps',
              mensaje: 'GPS array sin valores válidos'
            });
            resultados.procesados++;
            continue;
          }
        }

        // 7️⃣ Convertir a decimal
        const convertirADecimal = (coordenada) => {
          // Si ya es un número decimal, devolverlo
          if (typeof coordenada === 'number' && !isNaN(coordenada)) {
            return coordenada;
          }

          // Si es array DMS [grados, minutos, segundos]
          if (Array.isArray(coordenada) && coordenada.length >= 2) {
            const grados = parseFloat(coordenada[0]) || 0;
            const minutos = parseFloat(coordenada[1]) || 0;
            const segundos = parseFloat(coordenada[2]) || 0;

            // Validar que al menos grados sea válido
            if (isNaN(grados)) return null;

            return grados + minutos / 60 + segundos / 3600;
          }

          return null;
        };

        let latitud = convertirADecimal(gpsLat);
        let longitud = convertirADecimal(gpsLng);

        // 8️⃣ VALIDACIÓN 3: Verificar conversión exitosa
        if (latitud === null || longitud === null || isNaN(latitud) || isNaN(longitud)) {
          console.log(`❌ No se pudieron convertir coordenadas`);
          resultados.sinGPS++;
          resultados.detalles.push({
            id: archivo.id,
            nombre: archivo.nombreArchivo,
            estado: 'sin-gps',
            mensaje: 'Conversión de coordenadas falló'
          });
          resultados.procesados++;
          continue;
        }

        // 9️⃣ Aplicar hemisferio (N/S, E/W)
        if (gpsLatRef && typeof gpsLatRef === 'string' && gpsLatRef.toLowerCase() === 's') {
          latitud = -latitud;
        }
        if (gpsLngRef && typeof gpsLngRef === 'string' && gpsLngRef.toLowerCase() === 'w') {
          longitud = -longitud;
        }

        // 🔟 VALIDACIÓN 4: Verificar rango válido
        if (latitud < -90 || latitud > 90 || longitud < -180 || longitud > 180) {
          console.log(`❌ Coordenadas fuera de rango: ${latitud}, ${longitud}`);
          resultados.sinGPS++;
          resultados.detalles.push({
            id: archivo.id,
            nombre: archivo.nombreArchivo,
            estado: 'sin-gps',
            mensaje: `Coordenadas fuera de rango: lat=${latitud}, lng=${longitud}`
          });
          resultados.procesados++;
          continue;
        }

        // 1️⃣1️⃣ Crear objeto JSON LIMPIO con SOLO coordenadas
        const coordenadasLimpias = {
          latitud: parseFloat(latitud.toFixed(6)),
          longitud: parseFloat(longitud.toFixed(6)),
          altitud: (gpsAlt && typeof gpsAlt === 'number' && !isNaN(gpsAlt)) ? Math.round(gpsAlt) : 0
        };

        const gpsJSON = JSON.stringify(coordenadasLimpias);

        console.log('✅ Coordenadas limpias JSON:', gpsJSON);

        // 1️⃣2️⃣ Actualizar en base de datos
        await new Promise((resolve, reject) => {
          db.run(
            `UPDATE archivos 
              SET geolocalizacion = ?, 
                  fechaActualizacion = datetime('now') 
              WHERE id = ?`,
            [gpsJSON, archivo.id],
            function (err) {
              if (err) return reject(err);
              resolve();
            }
          );
        });

        resultados.actualizados++;
        resultados.detalles.push({
          id: archivo.id,
          nombre: archivo.nombreArchivo,
          estado: 'actualizado',
          geolocalizacion: coordenadasLimpias
        });
        resultados.procesados++;

      } catch (error) {
        console.error(`❌ Error procesando: ${error.message}`);
        resultados.errores++;
        resultados.detalles.push({
          id: archivo.id,
          nombre: archivo.nombreArchivo,
          estado: 'error',
          mensaje: error.message
        });
        resultados.procesados++;
      }
    }

    console.log('\n🏁 =============== PROCESAMIENTO COMPLETADO ===============');
    console.log(`📊 Resultados:`);
    console.log(`   - Total: ${resultados.total}`);
    console.log(`   - Procesados: ${resultados.procesados}`);
    console.log(`   - Actualizados: ${resultados.actualizados}`);
    console.log(`   - Sin GPS: ${resultados.sinGPS}`);
    console.log(`   - Errores: ${resultados.errores}`);

    res.json(resultados);

  } catch (error) {
    console.error('❌ Error fatal:', error);
    res.status(500).json({
      error: 'Error en procesamiento masivo: ' + error.message
    });
  }
});

console.log('✅ Endpoint de procesamiento GPS registrado correctamente');

// ========================================================================
// NUEVO ENDPOINT: LEER METADATOS EXIF PARA AUTO-ASIGNACIÓN CON IA
// ========================================================================

console.log('📸 Registrando endpoint de lectura EXIF para auto-asignación...');

/**
 * GET /api/archivos/:id/exif
 * Lee metadatos EXIF de un archivo (GPS, fecha, hora)
 * Usado por el servicio de auto-asignación con IA
 */
app.get('/archivos/:id/exif', async (req, res) => {
  try {
    const { id } = req.params;

    console.log(`📸 Leyendo EXIF del archivo ID: ${id}`);

    // 1. Buscar archivo en BD
    const archivo = await new Promise((resolve, reject) => {
      db.get('SELECT * FROM archivos WHERE id = ?', [id], (err, row) => {
        if (err) return reject(err);
        resolve(row);
      });
    });

    if (!archivo) {
      console.warn(`❌ Archivo ${id} no encontrado en BD`);
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }

    console.log(`  📁 Archivo encontrado: ${archivo.nombreArchivo}`);
    console.log(`  📂 Tipo: ${archivo.tipo}`);

    // 2. Verificar que sea imagen o video
    if (!['imagen', 'foto', 'video'].includes(archivo.tipo)) {
      console.log(`  ⚠️ No es imagen/video, devolviendo solo fecha de creación`);
      return res.json({
        gps: null,
        fecha: archivo.fechaCreacion,
        hora: archivo.horaCaptura,
        ciudad: null,
        region: null,
        pais: null
      });
    }

    // 3. Construir ruta completa del archivo
    const rutaCompleta = path.isAbsolute(archivo.rutaArchivo)
      ? archivo.rutaArchivo
      : path.join(uploadsPath, archivo.rutaArchivo);

    console.log(`  📍 Ruta completa: ${rutaCompleta}`);

    // 4. Verificar que el archivo físico existe
    if (!fs.existsSync(rutaCompleta)) {
      console.warn(`  ❌ Archivo físico no existe: ${rutaCompleta}`);
      return res.json({
        gps: null,
        fecha: archivo.fechaCreacion,
        hora: archivo.horaCaptura,
        ciudad: null,
        region: null,
        pais: null
      });
    }

    // 5. Leer archivo físico
    let archivoBuffer;
    try {
      archivoBuffer = fs.readFileSync(rutaCompleta);
      console.log(`  ✅ Archivo leído correctamente (${archivoBuffer.length} bytes)`);
    } catch (error) {
      console.error(`  ❌ Error leyendo archivo:`, error.message);
      return res.json({
        gps: null,
        fecha: archivo.fechaCreacion,
        hora: archivo.horaCaptura,
        ciudad: null,
        region: null,
        pais: null
      });
    }

    // 6. Extraer EXIF
    let exifData = null;
    try {
      const parser = ExifParser.create(archivoBuffer);
      exifData = parser.parse();
      console.log(`  📊 EXIF extraído: ${Object.keys(exifData.tags || {}).length} propiedades`);
    } catch (error) {
      console.warn(`  ⚠️ No se pudo leer EXIF:`, error.message);
    }

    // 7. Procesar datos EXIF
    const metadatos = {
      gps: null,
      fecha: archivo.fechaCreacion,
      hora: archivo.horaCaptura,
      ciudad: null,
      region: null,
      pais: null
    };

    if (exifData && exifData.tags) {
      // Extraer GPS
      if (exifData.tags.GPSLatitude && exifData.tags.GPSLongitude) {
        const lat = exifData.tags.GPSLatitude;
        const lon = exifData.tags.GPSLongitude;

        // Convertir a decimal si es necesario
        const latDecimal = typeof lat === 'number' ? lat : (Array.isArray(lat) ? lat[0] + lat[1] / 60 + lat[2] / 3600 : lat);
        const lonDecimal = typeof lon === 'number' ? lon : (Array.isArray(lon) ? lon[0] + lon[1] / 60 + lon[2] / 3600 : lon);

        metadatos.gps = `${latDecimal},${lonDecimal}`;
        console.log(`  🌍 GPS encontrado: ${metadatos.gps}`);

        // Obtener ubicación desde GPS (geocoding reverso)
        try {
          const ubicacion = await obtenerUbicacionDesdeGPS(latDecimal, lonDecimal);
          if (ubicacion) {
            metadatos.ciudad = ubicacion.ciudad;
            metadatos.region = ubicacion.region;
            metadatos.pais = ubicacion.pais;
            console.log(`  📍 Ubicación: ${ubicacion.ciudad}, ${ubicacion.region}, ${ubicacion.pais}`);
          }
        } catch (error) {
          console.warn(`  ⚠️ Error en geocoding:`, error.message);
        }
      } else {
        console.log(`  ⚠️ No hay datos GPS en EXIF`);
      }

      // Extraer fecha/hora EXIF (más precisa que la del filesystem)
      if (exifData.tags.DateTimeOriginal) {
        const dt = exifData.tags.DateTimeOriginal;
        if (typeof dt === 'number') {
          const fechaExif = new Date(dt * 1000);
          metadatos.fecha = fechaExif.toISOString();
          metadatos.hora = fechaExif.toTimeString().split(' ')[0];
        } else if (typeof dt === 'string') {
          const dateStr = dt.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3').replace(' ', 'T');
          const fechaExif = new Date(dateStr);
          metadatos.fecha = fechaExif.toISOString();
          metadatos.hora = fechaExif.toTimeString().split(' ')[0];
        } else if (dt instanceof Date) {
          metadatos.fecha = dt.toISOString();
          metadatos.hora = dt.toTimeString().split(' ')[0];
        }
        console.log(`  📅 Fecha EXIF: ${metadatos.fecha}`);
      }
    }

    console.log(`✅ Metadatos EXIF procesados correctamente`);
    res.json(metadatos);

  } catch (error) {
    console.error('❌ Error en endpoint EXIF:', error);
    res.status(500).json({ error: 'Error al leer metadatos EXIF' });
  }
});

/**
 * 🌍 Función auxiliar: Obtiene ubicación desde coordenadas GPS (geocoding reverso)
 * Usa la API gratuita de OpenStreetMap (Nominatim)
 */
async function obtenerUbicacionDesdeGPS(lat, lon) {
  try {
    const data = await geocodificacionBackend.reverseGeocode({ lat, lon });
    if (data && data.address) {
      const address = data.address;
      return {
        ciudad: address.city || address.town || address.village || address.municipality,
        region: address.state || address.province || address.region,
        pais: address.country
      };
    }
    return null;
  } catch (error) {
    console.error('Error en geocoding:', error.message);
    return null;
  }
}

console.log('✅ Endpoint de lectura EXIF registrado correctamente');

// Función auxiliar para extraer coordenadas GPS
function extraerCoordendasGPS(exifTags) {
  try {
    console.log('🔍 [extraerCoordendasGPS] Tags recibidos:', JSON.stringify(exifTags).substring(0, 200));

    const { GPSLatitude, GPSLongitude, GPSLatitudeRef, GPSLongitudeRef, GPSAltitude } = exifTags;

    console.log('🔍 [extraerCoordendasGPS] GPS extraídos:', {
      GPSLatitude,
      GPSLongitude,
      GPSLatitudeRef,
      GPSLongitudeRef,
      GPSAltitude
    });

    // ✅ VALIDACIÓN 1: Verificar que existen
    if (!GPSLatitude || !GPSLongitude) {
      console.log('❌ [extraerCoordendasGPS] GPS no disponible');
      return null;
    }

    // ✅ VALIDACIÓN 2: Verificar que no sean null
    if (GPSLatitude === null || GPSLongitude === null) {
      console.log('❌ [extraerCoordendasGPS] GPS es null');
      return null;
    }

    // ✅ VALIDACIÓN 3: Si es array, verificar que tenga valores válidos
    if (Array.isArray(GPSLatitude)) {
      const tieneValores = GPSLatitude.some(v => v !== null && v !== undefined && !isNaN(v));
      if (!tieneValores) {
        console.log('❌ [extraerCoordendasGPS] Array de latitud sin valores válidos');
        return null;
      }
    }

    if (Array.isArray(GPSLongitude)) {
      const tieneValores = GPSLongitude.some(v => v !== null && v !== undefined && !isNaN(v));
      if (!tieneValores) {
        console.log('❌ [extraerCoordendasGPS] Array de longitud sin valores válidos');
        return null;
      }
    }

    // ✅ Función de conversión DENTRO de esta función para evitar conflictos
    const convertirADecimalLocal = (coordenada) => {
      console.log('🔄 [convertirADecimal] Entrada:', coordenada, 'Tipo:', typeof coordenada);

      // Si ya es un número
      if (typeof coordenada === 'number' && !isNaN(coordenada)) {
        console.log('✅ [convertirADecimal] Ya es número:', coordenada);
        return coordenada;
      }

      // Si es array DMS
      if (Array.isArray(coordenada) && coordenada.length >= 2) {
        const grados = parseFloat(coordenada[0]) || 0;
        const minutos = parseFloat(coordenada[1]) || 0;
        const segundos = parseFloat(coordenada[2]) || 0;

        if (isNaN(grados)) {
          console.log('❌ [convertirADecimal] Grados inválido');
          return null;
        }

        const resultado = grados + minutos / 60 + segundos / 3600;
        console.log('✅ [convertirADecimal] DMS convertido:', resultado);
        return resultado;
      }

      console.log('❌ [convertirADecimal] Tipo no soportado');
      return null;
    };

    let lat = convertirADecimalLocal(GPSLatitude);
    let lng = convertirADecimalLocal(GPSLongitude);

    console.log('🔄 [extraerCoordendasGPS] Conversión completada:', { lat, lng });

    // ✅ VALIDACIÓN 4: Verificar conversión exitosa
    if (lat === null || lng === null || isNaN(lat) || isNaN(lng)) {
      console.log('❌ [extraerCoordendasGPS] Conversión falló o resultó en NaN');
      return null;
    }

    // ✅ Aplicar hemisferio
    if (GPSLatitudeRef && typeof GPSLatitudeRef === 'string' && GPSLatitudeRef.toLowerCase() === 's') {
      lat = -lat;
    }
    if (GPSLongitudeRef && typeof GPSLongitudeRef === 'string' && GPSLongitudeRef.toLowerCase() === 'w') {
      lng = -lng;
    }

    // ✅ VALIDACIÓN 5: Verificar rango
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      console.log('❌ [extraerCoordendasGPS] Coordenadas fuera de rango:', { lat, lng });
      return null;
    }

    // ✅ Crear objeto LIMPIO con SOLO coordenadas
    const coordenadas = {
      latitud: parseFloat(lat.toFixed(6)),
      longitud: parseFloat(lng.toFixed(6)),
      altitud: (GPSAltitude && typeof GPSAltitude === 'number' && !isNaN(GPSAltitude)) ? Math.round(GPSAltitude) : 0
    };

    console.log('✅ [extraerCoordendasGPS] Coordenadas finales:', coordenadas);
    return JSON.stringify(coordenadas);

  } catch (error) {
    console.error('❌ [extraerCoordendasGPS] Error:', error);
    return null;
  }
}

// ❌ FUNCIÓN ELIMINADA - ahora cada endpoint usa su propia versión local
// function convertirADecimal(coordenada) {
//   if (typeof coordenada === 'number') return coordenada;
//   if (Array.isArray(coordenada) && coordenada.length >= 2) {
//     const grados = coordenada[0] || 0;
//     const minutos = coordenada[1] || 0;
//     const segundos = coordenada[2] || 0;
//     return grados + minutos / 60 + segundos / 3600;
//   }
//   return coordenada;
// }

// ----------------------------------------
// RUTAS PARA Archivos Asociados
// ----------------------------------------

console.log('📎 Registrando rutas de archivos asociados...');

// 1️⃣ GET archivos asociados (todos o por archivo principal)
app.get('/archivos-asociados', (req, res) => {
  const { archivoPrincipalId } = req.query;

  let sql = 'SELECT * FROM archivos_asociados';
  let params = [];

  if (archivoPrincipalId) {
    sql += ' WHERE archivoPrincipalId = ?';
    params.push(archivoPrincipalId);
  }

  sql += ' ORDER BY fechaCreacion DESC';

  db.all(sql, params, (err, rows) => {
    if (err) {
      console.error('❌ Error obteniendo archivos asociados:', err.message);
      return res.status(500).json({ error: err.message });
    }

    console.log(`✅ Encontrados ${rows.length} archivos asociados`);
    res.json(rows);
  });
});

// 2️⃣ GET archivo asociado individual por ID
app.get('/archivos-asociados/:id', (req, res) => {
  const { id } = req.params;

  db.get('SELECT * FROM archivos_asociados WHERE id = ?', [id], (err, row) => {
    if (err) {
      console.error('❌ Error obteniendo archivo asociado:', err.message);
      return res.status(500).json({ error: err.message });
    }

    if (!row) {
      return res.status(404).json({ error: 'Archivo asociado no encontrado' });
    }

    console.log('✅ Archivo asociado encontrado:', row.nombreArchivo);
    res.json(row);
  });
});

// 3️⃣ POST crear nuevo archivo asociado (solo metadatos)
app.post('/archivos-asociados', (req, res) => {
  const { archivoPrincipalId, tipo, nombreArchivo, rutaArchivo, descripcion } = req.body;

  console.log('📝 Creando archivo asociado:', {
    archivoPrincipalId,
    tipo,
    nombreArchivo,
    rutaArchivo,
    descripcion
  });

  // Validaciones
  if (!archivoPrincipalId || !tipo || !nombreArchivo || !rutaArchivo) {
    return res.status(400).json({
      error: 'Los campos archivoPrincipalId, tipo, nombreArchivo y rutaArchivo son obligatorios'
    });
  }

  if (!['audio', 'texto'].includes(tipo)) {
    return res.status(400).json({
      error: 'El tipo debe ser "audio" o "texto"'
    });
  }

  // Verificar que el archivo principal existe
  db.get('SELECT id FROM archivos WHERE id = ?', [archivoPrincipalId], (err, archivoExiste) => {
    if (err) {
      console.error('❌ Error verificando archivo principal:', err.message);
      return res.status(500).json({ error: err.message });
    }

    if (!archivoExiste) {
      return res.status(404).json({ error: 'El archivo principal no existe' });
    }

    const fechaActual = new Date().toISOString();

    db.run(
      `INSERT INTO archivos_asociados 
        (archivoPrincipalId, tipo, nombreArchivo, rutaArchivo, descripcion, fechaCreacion, fechaActualizacion, version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        archivoPrincipalId,
        tipo,
        nombreArchivo,
        rutaArchivo,
        descripcion || null,
        fechaActual,
        fechaActual,
        1
      ],
      function (err) {
        if (err) {
          console.error('❌ Error creando archivo asociado:', err.message);
          return res.status(500).json({ error: err.message });
        }

        console.log('✅ Archivo asociado creado con ID:', this.lastID);
        res.status(201).json({
          id: this.lastID,
          archivoPrincipalId,
          tipo,
          nombreArchivo,
          rutaArchivo,
          descripcion: descripcion || null,
          fechaCreacion: fechaActual,
          fechaActualizacion: fechaActual,
          version: 1
        });
      }
    );
  });
});

// 4️⃣ POST subir archivo asociado (archivo físico + metadatos)
app.post('/archivos-asociados/subir', upload.single('archivo'), (req, res) => {
  const archivo = req.file;
  const { archivoPrincipalId, tipo, descripcion } = req.body;

  console.log('📤 Subiendo archivo asociado - Inicio');
  console.log('📤 Parámetros recibidos:', { archivoPrincipalId, tipo, descripcion });
  console.log('📤 Archivo recibido:', archivo ? {
    originalname: archivo.originalname,
    mimetype: archivo.mimetype,
    size: archivo.size,
    path: archivo.path
  } : 'Ninguno');

  if (!archivo) {
    console.warn('⚠️ No se envió archivo para subir');
    return res.status(400).json({ error: 'No se envió archivo para subir' });
  }

  if (!archivoPrincipalId || !tipo) {
    console.warn('⚠️ Parámetros obligatorios faltantes');
    return res.status(400).json({ error: 'Los campos archivoPrincipalId y tipo son obligatorios' });
  }

  if (!['audio', 'texto', 'mapa_ubicacion', 'gpx', 'manifest', 'estadisticas'].includes(tipo)) {
    return res.status(400).json({ error: 'El tipo debe ser "audio", "texto", "mapa_ubicacion", "gpx", "manifest" o "estadisticas"' });
  }


  // Validar tipo de archivo según tipo y mimetype
  if (tipo === 'audio' && !archivo.mimetype.startsWith('audio/')) {
    console.warn('⚠️ Archivo no es audio:', archivo.mimetype);
    return res.status(400).json({ error: 'El archivo debe ser de tipo audio para el tipo "audio"' });
  }

  if (tipo === 'texto' && !['text/', 'application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].some(t => archivo.mimetype.includes(t))) {
    console.warn('⚠️ Archivo no es texto/PDF/documento:', archivo.mimetype);
    return res.status(400).json({ error: 'El archivo debe ser de tipo texto, PDF o documento para el tipo "texto"' });
  }

  if (tipo === 'imagen' && !archivo.mimetype.startsWith('image/')) {
    console.warn('⚠️ Archivo no es imagen:', archivo.mimetype);
    return res.status(400).json({ error: 'El archivo debe ser de tipo imagen para el tipo "imagen"' });
  }

  console.log('📤 Validación pasada, guardando en base de datos...');

  // Verificar que el archivo principal existe
  db.get('SELECT id FROM archivos WHERE id = ?', [archivoPrincipalId], (err, archivoExiste) => {
    if (err) {
      console.error('❌ Error verificando archivo principal:', err.message);
      return res.status(500).json({ error: err.message });
    }
    if (!archivoExiste) {
      console.warn('⚠️ Archivo principal no existe:', archivoPrincipalId);
      return res.status(404).json({ error: 'El archivo principal no existe' });
    }

    const fechaActual = new Date().toISOString();

    db.run(
      `INSERT INTO archivos_asociados 
        (archivoPrincipalId, tipo, nombreArchivo, rutaArchivo, descripcion, fechaCreacion, fechaActualizacion, version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        archivoPrincipalId,
        tipo,
        archivo.originalname,
        archivo.filename, // ✅ Guardar solo nombre relativo
        descripcion || null,
        fechaActual,
        fechaActual,
        1
      ],
      function (err) {
        if (err) {
          console.error('❌ Error guardando archivo asociado:', err.message);
          return res.status(500).json({ error: err.message });
        }

        console.log('✅ Archivo asociado subido con ID:', this.lastID);
        res.status(201).json({
          id: this.lastID,
          archivoPrincipalId: parseInt(archivoPrincipalId),
          tipo,
          nombreArchivo: archivo.originalname,
          rutaArchivo: archivo.path,
          descripcion: descripcion || null,
          fechaCreacion: fechaActual,
          fechaActualizacion: fechaActual,
          version: 1
        });
      }
    );
  });
});



// 5️⃣ PUT actualizar archivo asociado (solo metadatos)
app.put('/archivos-asociados/:id', (req, res) => {
  const { id } = req.params;
  const { tipo, nombreArchivo, rutaArchivo, descripcion } = req.body;

  console.log('📝 Actualizando metadatos de archivo asociado ID:', id, req.body);

  const campos = [];
  const valores = [];

  // Agregar campos condicionalmente
  if (tipo !== undefined) {
    if (!['audio', 'texto'].includes(tipo)) {
      return res.status(400).json({ error: 'El tipo debe ser "audio" o "texto"' });
    }
    campos.push('tipo = ?');
    valores.push(tipo);
  }
  if (nombreArchivo !== undefined) { campos.push('nombreArchivo = ?'); valores.push(nombreArchivo); }
  if (rutaArchivo !== undefined) { campos.push('rutaArchivo = ?'); valores.push(rutaArchivo); }
  if (descripcion !== undefined) { campos.push('descripcion = ?'); valores.push(descripcion); }

  // Incrementar versión y actualizar fecha
  campos.push('version = version + 1');
  campos.push("fechaActualizacion = datetime('now')");

  // Agregar ID al final para el WHERE
  valores.push(id);

  if (campos.length === 2) { // Solo fechaActualizacion y version
    return res.status(400).json({ error: 'No se proporcionaron campos para actualizar' });
  }

  const sql = `UPDATE archivos_asociados SET ${campos.join(', ')} WHERE id = ?`;

  console.log('📝 Ejecutando UPDATE:', { sql, valores });

  db.run(sql, valores, function (err) {
    if (err) {
      console.error('❌ Error actualizando archivo asociado:', err.message);
      return res.status(500).json({ error: err.message });
    }

    if (this.changes === 0) {
      console.warn('⚠️ No se actualizó ningún registro para ID:', id);
      return res.status(404).json({ error: 'Archivo asociado no encontrado' });
    }

    console.log('✅ Archivo asociado actualizado:', { changes: this.changes });

    // Devolver el archivo actualizado
    db.get('SELECT * FROM archivos_asociados WHERE id = ?', [id], (err, row) => {
      if (err) {
        console.error('❌ Error obteniendo archivo actualizado:', err.message);
        return res.status(500).json({ error: err.message });
      }

      res.json(row);
    });
  });
});

// ✅ PUT: Actualizar geolocalización de todas las fotos de una actividad
app.put('/archivos/actividad/:actividadId/geolocalizacion', (req, res) => {
  const { actividadId } = req.params;
  const { geolocalizacion } = req.body;

  if (!geolocalizacion) {
    return res.status(400).json({ error: 'Falta geolocalizacion en el body' });
  }

  const sql = `
      UPDATE archivos
      SET geolocalizacion = ?, fechaActualizacion = datetime('now')
      WHERE actividadId = ? AND tipo IN ('foto', 'imagen')
    `;

  db.run(sql, [geolocalizacion, actividadId], function (err) {
    if (err) {
      console.error('❌ Error actualizando geolocalización:', err.message);
      return res.status(500).json({ error: err.message });
    }

    console.log(`✅ Geolocalización actualizada en ${this.changes} archivo(s) de la actividad ${actividadId}`);
    res.json({ actualizados: this.changes });
  });
});

// ✅ PUT: Actualizar descripción de todas las fotos de una actividad
app.put('/archivos/actividad/:actividadId/descripcion', (req, res) => {
  const { actividadId } = req.params;
  const { descripcion } = req.body;

  if (descripcion === undefined) {
    return res.status(400).json({ error: 'Falta descripcion en el body' });
  }

  const sql = `
      UPDATE archivos
      SET descripcion = ?, fechaActualizacion = datetime('now')
      WHERE actividadId = ? AND tipo IN ('foto', 'imagen', 'video')
    `;

  db.run(sql, [descripcion, actividadId], function (err) {
    if (err) {
      console.error('❌ Error actualizando descripción:', err.message);
      return res.status(500).json({ error: err.message });
    }

    console.log(`✅ Descripción actualizada en ${this.changes} archivo(s) de la actividad ${actividadId}`);
    res.json({ actualizados: this.changes });
  });
});

// 6️⃣ PUT actualizar archivo asociado (archivo físico + metadatos)
app.put('/archivos-asociados/:id/archivo', upload.single('archivo'), (req, res) => {
  const { id } = req.params;
  const archivo = req.file;
  const { tipo, descripcion } = req.body;

  console.log('📤 Actualizando archivo físico asociado ID:', id, {
    tipo,
    descripcion,
    archivo: archivo ? archivo.originalname : 'No hay archivo'
  });

  if (!archivo) {
    return res.status(400).json({ error: 'No se envió archivo para actualizar' });
  }

  // Validar tipo si se proporciona
  if (tipo && !['audio', 'texto'].includes(tipo)) {
    return res.status(400).json({ error: 'El tipo debe ser "audio" o "texto"' });
  }

  // Validar tipo de archivo según el tipo especificado
  if (tipo === 'audio' && !archivo.mimetype.startsWith('audio/')) {
    return res.status(400).json({
      error: 'El archivo debe ser de tipo audio para el tipo "audio"'
    });
  }

  if (tipo === 'texto' && !['text/', 'application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].some(t => archivo.mimetype.includes(t))) {
    return res.status(400).json({
      error: 'El archivo debe ser de tipo texto, PDF o documento para el tipo "texto"'
    });
  }

  const campos = ['rutaArchivo = ?', 'nombreArchivo = ?'];
  const valores = [archivo.filename, archivo.originalname]; // ✅ Usar filename relativo

  if (tipo !== undefined) { campos.push('tipo = ?'); valores.push(tipo); }
  if (descripcion !== undefined) { campos.push('descripcion = ?'); valores.push(descripcion); }

  // Incrementar versión y actualizar fecha
  campos.push('version = version + 1');
  campos.push("fechaActualizacion = datetime('now')");

  valores.push(id);

  const sql = `UPDATE archivos_asociados SET ${campos.join(', ')} WHERE id = ?`;

  db.run(sql, valores, function (err) {
    if (err) {
      console.error('❌ Error actualizando archivo asociado con archivo:', err.message);
      return res.status(500).json({ error: err.message });
    }

    if (this.changes === 0) {
      return res.status(404).json({ error: 'Archivo asociado no encontrado' });
    }

    console.log('✅ Archivo asociado actualizado con nuevo archivo');

    // Devolver el archivo actualizado
    db.get('SELECT * FROM archivos_asociados WHERE id = ?', [id], (err, row) => {
      if (err) {
        return res.status(500).json({ error: err.message });
      }
      res.json(row);
    });
  });
});

// 7️⃣ DELETE archivo asociado
app.delete('/archivos-asociados/:id', (req, res) => {
  const { id } = req.params;

  console.log('🗑️ Eliminando archivo asociado ID:', id);

  // Primero obtener la ruta del archivo para eliminarlo físicamente
  db.get('SELECT rutaArchivo, nombreArchivo FROM archivos_asociados WHERE id = ?', [id], (err, archivo) => {
    if (err) {
      console.error('❌ Error obteniendo archivo asociado para eliminar:', err.message);
      return res.status(500).json({ error: err.message });
    }

    if (!archivo) {
      return res.status(404).json({ error: 'Archivo asociado no encontrado' });
    }

    // Eliminar registro de la base de datos
    db.run('DELETE FROM archivos_asociados WHERE id = ?', [id], function (err) {
      if (err) {
        console.error('❌ Error eliminando archivo asociado de BD:', err.message);
        return res.status(500).json({ error: err.message });
      }

      // Intentar eliminar archivo físico
      if (archivo.rutaArchivo) {
        try {
          const fullPath = path.isAbsolute(archivo.rutaArchivo) ? archivo.rutaArchivo : path.join(uploadsPath, archivo.rutaArchivo);
          if (fs.existsSync(fullPath)) {
            fs.unlinkSync(fullPath);
            console.log('✅ Archivo físico eliminado:', fullPath);
          }
        } catch (fsError) {
          console.warn('⚠️ No se pudo eliminar el archivo físico:', fsError.message);
        }
      }

      console.log('✅ Archivo asociado eliminado:', archivo.nombreArchivo);
      res.json({
        deleted: this.changes,
        nombreArchivo: archivo.nombreArchivo,
        mensaje: 'Archivo asociado eliminado correctamente'
      });
    });
  });
});

// 8️⃣ DELETE todos los archivos asociados de un archivo principal
app.delete('/archivos-asociados/archivo-principal/:archivoPrincipalId', (req, res) => {
  const { archivoPrincipalId } = req.params;

  console.log('🗑️ Eliminando todos los archivos asociados del archivo principal ID:', archivoPrincipalId);

  // Obtener todos los archivos asociados para eliminar archivos físicos
  db.all('SELECT rutaArchivo, nombreArchivo FROM archivos_asociados WHERE archivoPrincipalId = ?', [archivoPrincipalId], (err, archivos) => {
    if (err) {
      console.error('❌ Error obteniendo archivos asociados para eliminar:', err.message);
      return res.status(500).json({ error: err.message });
    }

    // Eliminar registros de la base de datos
    db.run('DELETE FROM archivos_asociados WHERE archivoPrincipalId = ?', [archivoPrincipalId], function (err) {
      if (err) {
        console.error('❌ Error eliminando archivos asociados de BD:', err.message);
        return res.status(500).json({ error: err.message });
      }

      // Intentar eliminar archivos físicos
      const fs = require('fs');
      let archivosEliminados = 0;

      archivos.forEach(archivo => {
        if (archivo.rutaArchivo) {
          try {
            if (fs.existsSync(archivo.rutaArchivo)) {
              fs.unlinkSync(archivo.rutaArchivo);
              archivosEliminados++;
              console.log('✅ Archivo físico eliminado:', archivo.rutaArchivo);
            }
          } catch (fsError) {
            console.warn('⚠️ No se pudo eliminar archivo físico:', archivo.rutaArchivo, fsError.message);
          }
        }
      });

      console.log(`✅ Eliminados ${this.changes} archivos asociados (${archivosEliminados} archivos físicos)`);
      res.json({
        deleted: this.changes,
        archivosEliminados,
        mensaje: `${this.changes} archivos asociados eliminados correctamente`
      });
    });
  });
});

// 9️⃣ GET descargar archivo asociado
app.get('/archivos-asociados/:id/descargar', (req, res) => {
  const { id } = req.params;

  console.log('📥 Descargando archivo asociado ID:', id);

  db.get(
    'SELECT * FROM archivos_asociados WHERE id = ?',
    [id],
    (err, row) => {
      if (err) {
        console.error('❌ Error BD:', err.message);
        return res.status(500).json({ error: 'Database error' });
      }

      if (!row) {
        console.error('❌ Archivo asociado no encontrado: ID', id);
        return res.status(404).json({ error: 'Archivo asociado no encontrado' });
      }

      console.log('📁 Ruta en BD:', row.rutaArchivo);

      // ✅ CORRECCIÓN: Detectar si la ruta es absoluta o relativa
      let filePath;

      // Verificar si la ruta es absoluta (Windows: C:\ o Linux: /)
      if (path.isAbsolute(row.rutaArchivo)) {
        // Ya es absoluta, usar tal cual
        filePath = row.rutaArchivo;
        console.log('✓ Ruta absoluta detectada, usando directamente');
      } else {
        // Es relativa, combinar con uploadsPath
        filePath = path.join(uploadsPath, row.rutaArchivo);
        console.log('✓ Ruta relativa detectada, combinando con uploadsPath');
      }

      console.log('📁 Ruta completa del archivo:', filePath);

      if (!fs.existsSync(filePath)) {
        console.error('❌ Archivo físico no existe:', filePath);
        console.error('   Directorio padre existe:', fs.existsSync(path.dirname(filePath)));
        console.error('   Archivos en directorio:');

        try {
          const dir = path.dirname(filePath);
          if (fs.existsSync(dir)) {
            const files = fs.readdirSync(dir);
            files.forEach(f => console.error(`     - ${f}`));
          }
        } catch (e) {
          console.error('   No se pudo listar directorio');
        }

        return res.status(404).json({ error: 'Archivo físico no encontrado en disco' });
      }

      console.log('✅ Descargando archivo asociado:', row.nombreArchivo);
      res.download(filePath, row.nombreArchivo);
    }
  );
});

// ----------------------------------------
// 🆕 POST: Corregir fechas desde nombre de archivo
// ----------------------------------------
app.post('/actividades/:id/corregir-fechas-nombre', (req, res) => {
  const { id } = req.params;

  console.log('🔄 Corrigiendo fechas desde nombres de archivo para actividad:', id);

  // 1️⃣ Obtener todos los archivos de la actividad
  db.all('SELECT * FROM archivos WHERE actividadId = ? ORDER BY nombreArchivo ASC', [id], (err, archivos) => {
    if (err) {
      return res.status(500).json({ error: err.message });
    }

    if (!archivos || archivos.length === 0) {
      return res.status(404).json({ error: 'No hay archivos en esta actividad' });
    }

    let ultimaFechaExtraida = null;
    let archivosActualizados = 0;
    let archivosSinFecha = 0;

    // 2️⃣ Procesar cada archivo
    const updates = [];

    archivos.forEach((archivo) => {
      let fechaCaptura = null;

      // 3️⃣ Intentar extraer fecha del nombre (v2 mejorada)
      let match;
      let extractMode = null;

      // a) Timestamp (13 dígitos al inicio o con prefijos de Dynamics: recording-, JPEG_, VID_)
      if (match = archivo.nombreArchivo.match(/(?:^|recording-|JPEG_|VID_)(\d{13})/)) {
        fechaCaptura = new Date(parseInt(match[1]));
        extractMode = "Timestamp";
      }
      // b) Formato Espacio/Punto: 2014-11-15 12.25.30
      else if (match = archivo.nombreArchivo.match(/(\d{4})-(\d{2})-(\d{2}) (\d{2})\.(\d{2})\.(\d{2})/)) {
        const d = [parseInt(match[1]), parseInt(match[2]), parseInt(match[3])];
        if (d[1] >= 1 && d[1] <= 12 && d[2] >= 1 && d[2] <= 31) {
          fechaCaptura = new Date(d[0], d[1] - 1, d[2], parseInt(match[4]), parseInt(match[5]), parseInt(match[6]));
          extractMode = "Space/Dot";
        }
      }
      // c) Estilo WhatsApp: IMG-20141115-WA0014
      else if (match = archivo.nombreArchivo.match(/IMG-(\d{4})(\d{2})(\d{2})-WA/)) {
        fechaCaptura = new Date(parseInt(match[1]), parseInt(match[2]) - 1, parseInt(match[3]), 12, 0, 0);
        extractMode = "WhatsApp";
      }
      // d) Estilo Guión Bajo (Estándar): IMG_20220129_134353
      else if (match = archivo.nombreArchivo.match(/(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/)) {
        const d = [parseInt(match[1]), parseInt(match[2]), parseInt(match[3])];
        if (d[1] >= 1 && d[1] <= 12 && d[2] >= 1 && d[2] <= 31) {
          fechaCaptura = new Date(d[0], d[1] - 1, d[2], parseInt(match[4]), parseInt(match[5]), parseInt(match[6]));
          extractMode = "Underscore";
        }
      }
      // e) Dígitos continuos (14 dígitos): 20250501143632
      else if (match = archivo.nombreArchivo.match(/(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/)) {
        const d = [parseInt(match[1]), parseInt(match[2]), parseInt(match[3])];
        if (d[1] >= 1 && d[1] <= 12 && d[2] >= 1 && d[2] <= 31) {
          fechaCaptura = new Date(d[0], d[1] - 1, d[2], parseInt(match[4]), parseInt(match[5]), parseInt(match[6]));
          extractMode = "Continuous";
        }
      }
      // f) Fecha con guiones solamente: 2014-11-15
      else if (match = archivo.nombreArchivo.match(/(\d{4})-(\d{2})-(\d{2})/)) {
        const d = [parseInt(match[1]), parseInt(match[2]), parseInt(match[3])];
        if (d[1] >= 1 && d[1] <= 12 && d[2] >= 1 && d[2] <= 31) {
          fechaCaptura = new Date(d[0], d[1] - 1, d[2], 12, 0, 0);
          extractMode = "HyphenDate";
        }
      }
      // g) Solo 8 dígitos (Fecha): 20141115
      else if (match = archivo.nombreArchivo.match(/(\d{4})(\d{2})(\d{2})/)) {
        const d = [parseInt(match[1]), parseInt(match[2]), parseInt(match[3])];
        if (d[1] >= 1 && d[1] <= 12 && d[2] >= 1 && d[2] <= 31) {
          fechaCaptura = new Date(d[0], d[1] - 1, d[2], 12, 0, 0);
          extractMode = "8-Digits";
        }
      }

      if (fechaCaptura) {
        ultimaFechaExtraida = fechaCaptura;
        console.log(`✅ Fecha extraída (${extractMode}) de ${archivo.nombreArchivo}:`, fechaCaptura);
      } else if (ultimaFechaExtraida) {
        // 4️⃣ Si no se pudo extraer, usar la última fecha válida
        fechaCaptura = new Date(ultimaFechaExtraida);
        console.log(`⚠️ Usando fecha anterior para ${archivo.nombreArchivo}`);
      }

      // 5️⃣ Si hay fecha válida, preparar actualización
      if (fechaCaptura) {
        const horaCaptura = fechaCaptura.toTimeString().substring(0, 8); // HH:MM:SS
        const fechaCreacion = fechaCaptura.toISOString().split('T')[0]; // YYYY-MM-DD

        updates.push({
          id: archivo.id,
          horaCaptura,
          fechaCreacion,
          nombreArchivo: archivo.nombreArchivo
        });
      } else {
        archivosSinFecha++;
      }
    });

    // 6️⃣ Si no se pudo extraer ninguna fecha
    if (updates.length === 0) {
      return res.status(400).json({
        error: 'No se pudo extraer fechas de ningún archivo. Por favor, corrígelas manualmente.',
        archivosSinFecha
      });
    }

    // 7️⃣ Actualizar todos los archivos
    const updatePromises = updates.map(update => {
      return new Promise((resolve) => {
        db.run(
          'UPDATE archivos SET horaCaptura = ?, fechaCreacion = ? WHERE id = ?',
          [update.horaCaptura, update.fechaCreacion, update.id],
          (err) => {
            if (!err) {
              archivosActualizados++;
              console.log(`📝 Actualizado ${update.nombreArchivo}: ${update.fechaCreacion} ${update.horaCaptura}`);
            }
            resolve();
          }
        );
      });
    });

    // 8️⃣ Esperar a que terminen todas las actualizaciones
    Promise.all(updatePromises).then(() => {
      // 9️⃣ Actualizar itinerario y viaje
      actualizarItinerarioYViaje(id, (success) => {
        if (success) {
          res.json({
            message: 'Fechas corregidas exitosamente',
            archivosActualizados,
            archivosSinFecha
          });
        } else {
          res.status(500).json({ error: 'Error actualizando itinerario/viaje' });
        }
      });
    });
  });
});

// ============================================
// ✨ NUEVO ENDPOINT: Actualizar actividadId masivamente
// ============================================

/**
 * POST /archivos/actualizar-actividad-masiva
 * Actualiza la actividadId de múltiples archivos de una sola vez
 * Body: { archivosIds: number[], nuevaActividadId: number }
 */
app.post('/archivos/actualizar-actividad-masiva', (req, res) => {
  const { archivosIds, nuevaActividadId } = req.body;

  console.log(`\n🔄 =============== ACTUALIZACIÓN MASIVA DE ACTIVIDAD ===============`);
  console.log(`📦 Archivos a actualizar: ${archivosIds?.length || 0}`);
  console.log(`🎯 Nueva actividadId: ${nuevaActividadId}`);

  // Validaciones
  if (!archivosIds || !Array.isArray(archivosIds) || archivosIds.length === 0) {
    return res.status(400).json({
      error: 'Se requiere un array de archivosIds no vacío'
    });
  }

  if (!nuevaActividadId || isNaN(Number(nuevaActividadId))) {
    return res.status(400).json({
      error: 'Se requiere una nuevaActividadId válida'
    });
  }

  // Construir consulta SQL con placeholders
  const placeholders = archivosIds.map(() => '?').join(',');
  const sql = `UPDATE archivos SET actividadId = ?, fechaActualizacion = datetime('now') WHERE id IN (${placeholders})`;

  // Parámetros: [nuevaActividadId, ...archivosIds]
  const params = [nuevaActividadId, ...archivosIds];

  console.log('📝 Ejecutando actualización masiva...');

  db.run(sql, params, function (err) {
    if (err) {
      console.error('❌ Error en actualización masiva:', err.message);
      return res.status(500).json({ error: err.message });
    }

    console.log(`✅ Actualización completada: ${this.changes} archivo(s) actualizado(s)`);

    res.json({
      actualizados: this.changes,
      mensaje: `${this.changes} archivo(s) reasignado(s) a la actividad ${nuevaActividadId}`
    });
  });
});

console.log('✅ Endpoint de actualización masiva de actividad registrado correctamente');

// ----------------------------------------
// 🔧 Función auxiliar: Actualizar itinerario y viaje
// ----------------------------------------
function actualizarItinerarioYViaje(actividadId, callback) {
  // Obtener la actividad y su itinerario
  db.get('SELECT itinerarioId FROM actividades WHERE id = ?', [actividadId], (err, actividad) => {
    if (err || !actividad) {
      console.error('❌ Error obteniendo actividad:', err?.message);
      return callback(false);
    }

    const itinerarioId = actividad.itinerarioId;

    // Obtener la fecha más temprana y más tardía de los archivos
    db.get(
      `SELECT 
          MIN(fechaCreacion || ' ' || horaCaptura) as fechaMin,
          MAX(fechaCreacion || ' ' || horaCaptura) as fechaMax
        FROM archivos WHERE actividadId = ?`,
      [actividadId],
      (err, result) => {
        if (err || !result.fechaMin) {
          console.error('❌ Error obteniendo fechas de archivos:', err?.message);
          return callback(false);
        }

        const fechaInicio = result.fechaMin.split(' ')[0]; // Solo la fecha
        const fechaFin = result.fechaMax.split(' ')[0];

        console.log(`📅 Actualizando itinerario ${itinerarioId}: ${fechaInicio} - ${fechaFin}`);

        // ✅ Actualizar ItinerarioGeneral (nombre correcto de la tabla)
        db.run(
          `UPDATE ItinerarioGeneral 
            SET fechaInicio = datetime(?, 'start of day'),
                fechaFin = datetime(?, 'start of day', '+23 hours', '+59 minutes', '+59 seconds')
            WHERE id = ?`,
          [fechaInicio, fechaFin, itinerarioId],
          (err) => {
            if (err) {
              console.error('❌ Error actualizando ItinerarioGeneral:', err.message);
              return callback(false);
            }

            console.log('✅ ItinerarioGeneral actualizado correctamente');

            // Obtener viaje del itinerario
            db.get('SELECT viajePrevistoId FROM ItinerarioGeneral WHERE id = ?', [itinerarioId], (err, itinerario) => {
              if (err || !itinerario) {
                console.error('❌ Error obteniendo itinerario:', err?.message);
                return callback(false);
              }

              console.log(`📅 Actualizando viaje ${itinerario.viajePrevistoId}: ${fechaInicio} - ${fechaFin}`);

              // Actualizar tabla viajes
              db.run(
                `UPDATE viajes 
    SET fecha_inicio = date(?),
        fecha_fin = date(?)
    WHERE id = ?`,
                [fechaInicio, fechaFin, itinerario.viajePrevistoId],
                (err) => {
                  if (err) {
                    console.error('❌ Error actualizando viaje:', err.message);
                    return callback(false);
                  }
                  console.log('✅ Viaje actualizado correctamente');
                  callback(true);
                }
              );
            });
          }
        );
      }
    );
  });
}

console.log('✅ Rutas de archivos asociados registradas correctamente');

// ----------------------------------------
// NUEVO: ENDPOINT DE IMPORTACIÓN DE TRACKINGS GPS
// ----------------------------------------

console.log('📥 Registrando endpoint de importación de trackings...');

// Configurar multer para importación con múltiples archivos
const importStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    console.log(`📁 [MULTER] Procesando destino para: ${file.originalname}`);
    const tempPath = path.join(uploadsPath, 'temp-imports');
    if (!fs.existsSync(tempPath)) {
      fs.mkdirSync(tempPath, { recursive: true });
    }
    cb(null, tempPath);
  },
  filename: (req, file, cb) => {
    try {
      // ✅ CRÍTICO: Decodificar nombres de archivo URL-encoded del File System Access API
      // Los nombres vienen como: "tree/primary%3ADocuments%2FAudioPhotoApp/document/primary%3ADocuments%2FAudioPhotoApp%2Frecorrido.gpx"
      // Necesitamos extraer solo el nombre del archivo: "recorrido.gpx"

      let decodedName = decodeURIComponent(file.originalname);
      console.log(`🔍 [MULTER] Nombre original: ${file.originalname}`);
      console.log(`🔍 [MULTER] Nombre decodificado: ${decodedName}`);

      // Extraer solo el basename (último segmento después de /)
      const basename = path.basename(decodedName);
      console.log(`🔍 [MULTER] Basename extraído: ${basename}`);

      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
      const filename = uniqueSuffix + '-' + basename;
      console.log(`📝 [MULTER] Guardando archivo como: ${filename}`);

      cb(null, filename);
    } catch (error) {
      console.error(`❌ [MULTER] Error procesando nombre de archivo:`, error);
      // Fallback: usar un nombre genérico si falla la decodificación
      const fallbackName = Date.now() + '-' + Math.round(Math.random() * 1E9) + '-file';
      cb(null, fallbackName);
    }
  }
});

const importUpload = multer({
  storage: importStorage,
  limits: {
    fileSize: 5 * 1024 * 1024 * 1024, // ✅ AUMENTAR a 5 GB por archivo
    files: 500, // ✅ AUMENTAR de 200 a 500
    fieldSize: 5 * 1024 * 1024 * 1024,
    parts: 1000 // ✅ AUMENTAR de 500 a 1000 (partes totales)
  }
});

console.log('🔧 [DEBUG] Antes de registrar endpoint:');
console.log('   importUpload:', typeof importUpload);
console.log('   importUpload.any:', typeof importUpload?.any);

console.log('✅ [DEBUG] importUpload creado correctamente');
console.log('   Tipo:', typeof importUpload);
console.log('   Método any():', typeof importUpload.any);

// (Preflight manejado por global cors())

/**
 * POST /api/import-tracking
 * Importa un tracking completo desde AudioPhotoApp
 * Recibe: FormData con archivos + metadata
 */
// ✅ DESPUÉS (CORRECTO - CORS manejado globalmente)
/**
 * POST /mtp/extraer-videos-dynamics
 * POST /api/mtp/extraer-videos-dynamics
 * Extrae automáticamente los vídeos de una ruta en Modo Dynamics
 * desde el móvil conectado por USB (DCIM/AudioPhotoApp/videos o DCIM/AudioPhotoApp)
 */
const manejarExtraccionMtpDynamics = async (req, res) => {
  try {
    const { fecha, nombresManifest } = req.body || {};
    console.log('\n📹 [MTP DYNAMICS] Petición de extracción recibida. Fecha: ' + fecha + ', Nombres:', nombresManifest);

    const tempFolder = path.join(uploadsPath, 'temp-dynamics-videos', String(Date.now()));
    if (!fs.existsSync(tempFolder)) {
      fs.mkdirSync(tempFolder, { recursive: true });
    }

    const scriptPath = path.join(__dirname, 'scripts', 'extraer_videos_mtp.ps1');
    if (!fs.existsSync(scriptPath)) {
      return res.status(500).json({ success: false, mensaje: 'No se encuentra el script: ' + scriptPath, videos: [] });
    }

    const { execFile } = require('child_process');
    const args = [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-Fecha', fecha || '',
      '-DestDir', tempFolder
    ];

    if (Array.isArray(nombresManifest) && nombresManifest.length > 0) {
      args.push('-NombresManifest', nombresManifest.join(','));
    }

    console.log('🚀 Ejecutando script MTP: powershell ' + args.join(' '));

    execFile('powershell.exe', args, { timeout: 180000, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        console.error('❌ Error ejecutando extraer_videos_mtp.ps1:', err.message);
        return res.status(500).json({ success: false, mensaje: 'Error ejecutando script MTP: ' + err.message, videos: [] });
      }

      console.log('📄 Salida script MTP:', (stdout || '').trim().substring(0, 300));
      try {
        const jsonMatch = stdout.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const resultado = JSON.parse(jsonMatch[0]);
          return res.json(resultado);
        } else {
          return res.json({ success: false, mensaje: 'Respuesta del script no reconocida', videos: [] });
        }
      } catch (parseErr) {
        return res.status(500).json({ success: false, mensaje: parseErr.message, videos: [] });
      }
    });

  } catch (error) {
    console.error('❌ Error en endpoint /mtp/extraer-videos-dynamics:', error);
    res.status(500).json({ success: false, mensaje: error.message, videos: [] });
  }
};

app.post('/mtp/extraer-videos-dynamics', manejarExtraccionMtpDynamics);
app.post('/api/mtp/extraer-videos-dynamics', manejarExtraccionMtpDynamics);

app.post('/import-tracking', (req, res, next) => {

  console.log('\n🔍 [DEBUG] Middleware ejecutado - Antes de multer');
  console.log('   Content-Type:', req.headers['content-type']);
  console.log('   Method:', req.method);
  console.log('   URL:', req.url);
  console.log('   Content-Length:', req.headers['content-length']);

  // ✅ AUMENTAR TIMEOUT: 30 minutos para archivos grandes
  req.setTimeout(30 * 60 * 1000); // 30 minutos
  res.setTimeout(30 * 60 * 1000);

  let filesProcessed = 0;
  const startTime = Date.now();

  // Interceptar el stream para trackear progreso
  const originalOn = req.on.bind(req);
  req.on = function (event, handler) {
    if (event === 'file') {
      return originalOn(event, function (...args) {
        filesProcessed++;
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        console.log(`📦 [MULTER PROGRESS] Archivo ${filesProcessed} procesado (${elapsed}s)`);
        return handler.apply(this, args);
      });
    }
    return originalOn(event, handler);
  };

  importUpload.any()(req, res, (err) => {
    const totalTime = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`\n🔍 [DEBUG] Después de multer (${totalTime}s)`);
    console.log('   Error multer:', err || 'ninguno');
    console.log('   Files:', req.files?.length || 0);
    console.log('   Body keys:', Object.keys(req.body || {}));

    if (err) {
      console.error('❌ [MULTER] Error:', err.message);
      console.error('   Stack:', err.stack);
      return res.status(500).json({ error: err.message });
    }

    next();
  });
}, async (req, res) => {
  // Las cabeceras CORS ya están puestas en el middleware anterior
  req.setTimeout(600000);
  res.setTimeout(600000);

  console.log('\n🚀 =============== IMPORTACIÓN DE TRACKING ===============');
  console.log('📦 Archivos recibidos:', req.files?.length || 0);

  // 🔍 DEBUG: Ver exactamente qué nombres de archivo llegan
  if (req.files) {
    req.files.forEach((f, idx) => {
      console.log(`  [FILE ${idx}] originalname: "${f.originalname}" (decoded: "${decodeURIComponent(f.originalname)}")`);
    });
  }

  let viajeId = null;
  let itinerarioId = null;
  let actividadId = null;
  let manifestData = null;
  const archivosCreados = [];

  try {
    // 1. VALIDAR DATOS RECIBIDOS
    const { destino, tipoActividadId, videosMtpExtraidos, viajeId: viajeIdReq } = req.body;
    let mtpVideosList = [];
    if (videosMtpExtraidos) {
      try {
        mtpVideosList = typeof videosMtpExtraidos === 'string'
          ? JSON.parse(videosMtpExtraidos)
          : videosMtpExtraidos;
        console.log(`📹 [MTP DYNAMICS] Recibidos ${mtpVideosList.length} vídeos extraídos por MTP`);
      } catch (e) {
        console.warn('⚠️ Error parseando videosMtpExtraidos:', e.message);
      }
    }

    if (!destino || !tipoActividadId) {
      throw new Error('Faltan campos obligatorios: destino, tipoActividadId');
    }

    if (!req.files || req.files.length === 0) {
      throw new Error('No se recibieron archivos para importar');
    }

    console.log(`✅ Validación inicial completada`);
    console.log(`📍 Destino recibido: "${destino}"`);

    // 2. BUSCAR Y PARSEAR manifest.json Y estadisticas.json
    // ✨ MEJORADO: Decodificar y usar path.basename para ignorar rutas si vienen del móvil
    const manifestFile = req.files.find(f => path.basename(decodeURIComponent(f.originalname)) === 'manifest.json');
    if (!manifestFile) {
      throw new Error('No se encontró manifest.json en los archivos');
    }

    manifestData = JSON.parse(fs.readFileSync(manifestFile.path, 'utf8'));
    console.log('✅ Manifest parseado:', manifestData.nombre);

    // ✨ NUEVO: Intentar leer estadísticas adicionales de estadisticas.json si viene en el upload
    let extraStatsData = {};
    const statsUploadedFile = req.files.find(f => path.basename(decodeURIComponent(f.originalname)) === 'estadisticas.json');
    if (statsUploadedFile) {
      try {
        extraStatsData = JSON.parse(fs.readFileSync(statsUploadedFile.path, 'utf8'));
        console.log('✅ estadisticas.json parseado del upload');
      } catch (e) {
        console.warn('⚠️ Error parseando estadisticas.json (ignorado):', e.message);
      }
    }

    // ✨ Fusión profunda y selectores inteligentes para estadísticas
    // Buscamos en: 1. estadisticas.json (si existe), 2. manifest.estadisticas, 3. manifest (raíz)
    const getDeepStat = (keys) => {
      const sources = [
        extraStatsData,
        manifestData.estadisticas || {},
        manifestData
      ];
      for (const source of sources) {
        for (const key of keys) {
          if (source && source[key] !== undefined && source[key] !== null && source[key] !== '') {
            return source[key];
          }
        }
      }
      return null;
    };

    // Limpiador numérico (quita " km/h", " kcal", etc.)
    const parseNum = (val) => {
      if (val === undefined || val === null) return 0;
      if (typeof val === 'string') {
        const cleaned = val.replace(/[^\d.]/g, '');
        return parseFloat(cleaned) || 0;
      }
      return parseFloat(val) || 0;
    };

    // ========================================================================
    // 3. CALCULAR FECHA REAL DEL RECORRIDO Y EXTRAER UBICACIÓN DESDE GPS
    // ========================================================================
    const ExifParser = require('exif-parser');
    let fechaRecorridoReal;
    let destinoCompleto = destino;
    let coordenadasGPS = null;

    console.log('\n📅 Determinando fecha real del recorrido...');

    // PRIORIDAD 1: Leer EXIF de la primera foto (más fiable)
    if (manifestData.multimedia && manifestData.multimedia.length > 0) {
      const primeraFoto = manifestData.multimedia.find(m => m.tipo === 'foto');

      if (primeraFoto) {
        const nombreCompletoMedia = `${primeraFoto.nombre}.jpg`;
        const fotoFile = req.files.find(f => path.basename(decodeURIComponent(f.originalname)) === nombreCompletoMedia);

        if (fotoFile && fotoFile.path) {
          try {
            console.log(`📷 Leyendo EXIF de: ${fotoFile.originalname}`);
            const buffer = fs.readFileSync(fotoFile.path);
            const parser = ExifParser.create(buffer);
            const exifData = parser.parse();

            // EXTRAER FECHA
            if (exifData.tags?.DateTimeOriginal) {
              const dt = exifData.tags.DateTimeOriginal;
              let fechaExif;

              if (typeof dt === 'number') {
                fechaExif = new Date(dt * 1000);
              } else if (typeof dt === 'string') {
                const dateStr = dt.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3').replace(' ', 'T');
                fechaExif = new Date(dateStr);
              }

              if (fechaExif && !isNaN(fechaExif)) {
                const y = fechaExif.getFullYear();
                const m = String(fechaExif.getMonth() + 1).padStart(2, '0');
                const d = String(fechaExif.getDate()).padStart(2, '0');
                fechaRecorridoReal = `${y}-${m}-${d}`;
                console.log(`✅ [EXIF] Fecha extraída de metadatos: ${fechaRecorridoReal}`);
                console.log(`   Foto: ${fotoFile.originalname}`);
              }
            }

            // EXTRAER COORDENADAS GPS
            if (exifData.tags?.GPSLatitude && exifData.tags?.GPSLongitude) {
              coordenadasGPS = {
                lat: exifData.tags.GPSLatitude,
                lng: exifData.tags.GPSLongitude
              };
              console.log(`✅ [GPS EXIF] Coordenadas extraídas: ${coordenadasGPS.lat}, ${coordenadasGPS.lng}`);
            }

          } catch (exifErr) {
            console.log(`⚠️ Error leyendo EXIF: ${exifErr.message}`);
          }
        }
      }

      // Si no hay coordenadas en EXIF, usar las del manifest
      if (!coordenadasGPS && primeraFoto && primeraFoto.gps) {
        coordenadasGPS = {
          lat: primeraFoto.gps.lat,
          lng: primeraFoto.gps.lng
        };
        console.log(`✅ [GPS MANIFEST] Coordenadas del manifest: ${coordenadasGPS.lat}, ${coordenadasGPS.lng}`);
      }

      // Helper de validacion de ano, mes y dia
      const esFechaValidaYMD = (y, m, d) => {
        const iy = parseInt(y, 10);
        const im = parseInt(m, 10);
        const id = parseInt(d, 10);
        if (isNaN(iy) || isNaN(im) || isNaN(id)) return false;
        if (iy < 2000 || iy > 2100) return false;
        if (im < 1 || im > 12) return false;
        if (id < 1 || id > 31) return false;
        const testD = new Date(iy, im - 1, id);
        return testD.getFullYear() === iy && testD.getMonth() === im - 1 && testD.getDate() === id;
      };

      // PRIORIDAD 2: Timestamp en el manifest del primer multimedia
      if (!fechaRecorridoReal) {
        const primerMedia = manifestData.multimedia[0];
        if (primerMedia && primerMedia.timestamp) {
          const dt = new Date(primerMedia.timestamp);
          if (!isNaN(dt.getTime()) && dt.getFullYear() >= 2000) {
            fechaRecorridoReal = dt.toISOString().split("T")[0];
            console.log("✅ [MULTIMEDIA TIMESTAMP] Fecha extraida del timestamp:", fechaRecorridoReal);
          }
        }
      }

      // PRIORIDAD 3: Fecha del nombre del archivo multimedia si cumple patron estricto o 13 digitos
      if (!fechaRecorridoReal) {
        const primerMedia = manifestData.multimedia[0];
        if (primerMedia && primerMedia.archivo) {
          const match13 = primerMedia.archivo.match(/(\d{13})/);
          if (match13) {
            const dt = new Date(parseInt(match13[1], 10));
            if (!isNaN(dt.getTime()) && dt.getFullYear() >= 2000) {
              fechaRecorridoReal = dt.toISOString().split("T")[0];
              console.log("✅ [MULTIMEDIA 13-DIGITS] Fecha extraida de timestamp en nombre:", fechaRecorridoReal);
            }
          }

          if (!fechaRecorridoReal) {
            const matchFoto = primerMedia.archivo.match(/(?:JPEG_|IMG_|VID_|^)(\d{4})(\d{2})(\d{2})/);
            if (matchFoto && esFechaValidaYMD(matchFoto[1], matchFoto[2], matchFoto[3])) {
              const [_, y, m, d] = matchFoto;
              fechaRecorridoReal = `${y}-${m}-${d}`;
              console.log("✅ [MULTIMEDIA PATTERN] Fecha extraida del archivo:", fechaRecorridoReal);
            }
          }
        }
      }
    }

    // Helper de validacion general
    const esFechaValidaGeneral = (y, m, d) => {
      const iy = parseInt(y, 10);
      const im = parseInt(m, 10);
      const id = parseInt(d, 10);
      if (isNaN(iy) || isNaN(im) || isNaN(id)) return false;
      if (iy < 2000 || iy > 2100) return false;
      if (im < 1 || im > 12) return false;
      if (id < 1 || id > 31) return false;
      const testD = new Date(iy, im - 1, id);
      return testD.getFullYear() === iy && testD.getMonth() === im - 1 && testD.getDate() === id;
    };

    // PRIORIDAD 4: Fecha directa en el manifest (fecha o fecha_inicio)
    if (!fechaRecorridoReal && (manifestData.fecha || manifestData.fecha_inicio)) {
      const fCandidate = (manifestData.fecha_inicio || manifestData.fecha).split("T")[0];
      const parts = fCandidate.split("-");
      if (parts.length === 3 && esFechaValidaGeneral(parts[0], parts[1], parts[2])) {
        fechaRecorridoReal = fCandidate;
        console.log("✅ [MANIFEST FECHA] Fecha directa del manifest:", fechaRecorridoReal);
      }
    }

    // PRIORIDAD 5: Fecha del nombre del manifest (ej: Recorrido_20260705)
    if (!fechaRecorridoReal && manifestData.nombre) {
      const matchFormato = manifestData.nombre.match(/(\d{4})(\d{2})(\d{2})/);
      if (matchFormato && esFechaValidaGeneral(matchFormato[1], matchFormato[2], matchFormato[3])) {
        const [_, y, m, d] = matchFormato;
        fechaRecorridoReal = `${y}-${m}-${d}`;
        console.log("✅ [NOMBRE MANIFEST] Fecha extraida del manifest:", fechaRecorridoReal);
      }
    }

    // PRIORIDAD 6: Fecha de exportacion o actual (ultimo recurso)
    if (!fechaRecorridoReal) {
      if (manifestData.fecha_exportacion) {
        const dt = new Date(manifestData.fecha_exportacion);
        if (!isNaN(dt.getTime())) {
          fechaRecorridoReal = dt.toISOString().split("T")[0];
        }
      }
      if (!fechaRecorridoReal) {
        fechaRecorridoReal = new Date().toISOString().split("T")[0];
      }
      console.log("⚠️ [FALLBACK] Usando fecha alternativa:", fechaRecorridoReal);
    }
// ========================================================================
    // GEOCODIFICACIÓN INVERSA: Obtener dirección desde coordenadas GPS
    // ========================================================================
    if (coordenadasGPS) {
      try {
        console.log(`\n🌍 Obteniendo dirección desde coordenadas GPS...`);
        const geocodingData = await geocodificacionBackend.reverseGeocode({
          lat: coordenadasGPS.lat,
          lon: coordenadasGPS.lng,
          zoom: 10
        });

        if (geocodingData && geocodingData.address) {
          const addr = geocodingData.address;

          const ciudad = addr.city || addr.town || addr.village || addr.municipality || 'Ubicación';
          const provincia = addr.state || addr.province || addr.region || '';
          const pais = addr.country || destino;

          if (provincia) {
            destinoCompleto = `${ciudad}, ${provincia}, ${pais}`;
          } else {
            destinoCompleto = `${ciudad}, ${pais}`;
          }

          console.log(`✅ [GEOCODING] Dirección obtenida: ${destinoCompleto}`);
          console.log(`   Ciudad: ${ciudad}`);
          console.log(`   Provincia/Estado: ${provincia || 'N/A'}`);
          console.log(`   País: ${pais}`);
        } else {
          console.log(`⚠️ [GEOCODING] No se pudo obtener dirección, usando destino del frontend: ${destino}`);
          destinoCompleto = destino;
        }

      } catch (geocodingErr) {
        console.log(`⚠️ Error en geocodificación: ${geocodingErr.message}`);
        console.log(`   Usando destino del frontend: ${destino}`);
        destinoCompleto = destino;
      }
    } else {
      console.log(`⚠️ No hay coordenadas GPS disponibles, usando destino del frontend: ${destino}`);
      destinoCompleto = destino;
    }

    console.log('📝 FECHA DEL RECORRIDO:', fechaRecorridoReal);
    console.log('📍 DESTINO COMPLETO FINAL:', destinoCompleto);

    // ========================================================================
    // 3.5. INSPECCIÓN Y CÁLCULO DE MÉTRICAS CANÓNICAS DE GPX (HÍBRIDO / RELOJ / GENERAL)
    // ========================================================================
    const modoGpxImportacion = (req.body.modoGpxImportacion || 'reloj').toLowerCase();
    const watchGpxUploaded = req.files ? req.files.find(f => {
      const b = path.basename(decodeURIComponent(f.originalname));
      return b === 'recorrido_reloj.gpx' || b === 'recorrido_mifitness.gpx';
    }) : null;
    const regularGpxUploaded = req.files ? req.files.find(f => path.basename(decodeURIComponent(f.originalname)) === 'recorrido.gpx') : null;

    let metricasGpxCanonico = null;
    let gpxHibridoGenerado = null;
    let infoFusionHibrida = null;

    const horaInicioRef = manifestData?.estadisticas?.horaInicio || manifestData?.hora_inicio || '00:00';

    if (modoGpxImportacion === 'hibrido' && watchGpxUploaded && regularGpxUploaded && fs.existsSync(watchGpxUploaded.path) && fs.existsSync(regularGpxUploaded.path)) {
      try {
        console.log('🔀 [IMPORT GPX] Modo Híbrido solicitado por el usuario.');
        const rawWatch = fs.readFileSync(watchGpxUploaded.path, 'utf8');
        const rawRegular = fs.readFileSync(regularGpxUploaded.path, 'utf8');

        // Normalizar timestamps del reloj Xiaomi si tiene desfase UTC/local
        const watchNormalizado = normalizarTimestampsGpxRelojContenido(rawWatch, horaInicioRef, fechaRecorridoReal);

        const fusionRes = fusionarGpxHibrido(rawRegular, watchNormalizado, manifestData);
        if (fusionRes && fusionRes.gpxHibrido) {
          gpxHibridoGenerado = fusionRes.gpxHibrido;
          metricasGpxCanonico = fusionRes.metricas;
          infoFusionHibrida = fusionRes.infoFusion;
          console.log(`🔀 [GPX HÍBRIDO] Fusión completada con éxito: ${infoFusionHibrida.tramosVehiculo} tramos vehículo (${infoFusionHibrida.ptsVehiculo} pts), ${infoFusionHibrida.tramosCaminata} tramos caminata (${infoFusionHibrida.ptsCaminata} pts). Distancia híbrida: ${metricasGpxCanonico?.distanciaKm || 0} km.`);
        }
      } catch (errFusion) {
        console.error('❌ Error generando GPX híbrido, usando fallback:', errFusion.message);
      }
    }

    if (!metricasGpxCanonico) {
      if (modoGpxImportacion === 'audiofoto' || modoGpxImportacion === 'movil') {
        if (regularGpxUploaded && regularGpxUploaded.path && fs.existsSync(regularGpxUploaded.path)) {
          try {
            const rawContent = fs.readFileSync(regularGpxUploaded.path, 'utf8');
            metricasGpxCanonico = calcularMetricasDesdeGpxContenido(rawContent);
            if (metricasGpxCanonico && metricasGpxCanonico.distanciaKm > 0) {
              console.log(`📱 [GPX AUDIO-FOTO] Métricas del recorrido móvil: ${metricasGpxCanonico.distanciaKm} km (${metricasGpxCanonico.distanciaMetros} m), ${metricasGpxCanonico.puntos} puntos.`);
            }
          } catch (e) {
            console.warn('⚠️ Error midiendo GPX de Audio-Foto:', e.message);
          }
        }
      } else if (watchGpxUploaded && watchGpxUploaded.path && fs.existsSync(watchGpxUploaded.path)) {
        try {
          const rawContent = fs.readFileSync(watchGpxUploaded.path, 'utf8');
          metricasGpxCanonico = calcularMetricasDesdeGpxContenido(rawContent);
          if (metricasGpxCanonico && metricasGpxCanonico.distanciaKm > 0) {
            console.log(`⌚ [GPX RELOJ] Métricas de alta precisión detectadas: ${metricasGpxCanonico.distanciaKm} km (${metricasGpxCanonico.distanciaMetros} m), ${metricasGpxCanonico.puntos} puntos.`);
          }
        } catch (e) {
          console.warn('⚠️ Error midiendo GPX del reloj:', e.message);
        }
      } else if (regularGpxUploaded && regularGpxUploaded.path && fs.existsSync(regularGpxUploaded.path)) {
        try {
          const rawContent = fs.readFileSync(regularGpxUploaded.path, 'utf8');
          metricasGpxCanonico = calcularMetricasDesdeGpxContenido(rawContent);
          if (metricasGpxCanonico && metricasGpxCanonico.distanciaKm > 0) {
            console.log(`🗺️ [GPX GENERAL] Métricas del recorrido GPX: ${metricasGpxCanonico.distanciaKm} km (${metricasGpxCanonico.distanciaMetros} m), ${metricasGpxCanonico.puntos} puntos.`);
          }
        } catch (e) {
          console.warn('⚠️ Error midiendo GPX general:', e.message);
        }
      }
    }

    const [año, mes, dia] = (fechaRecorridoReal || new Date().toISOString().split('T')[0]).split('-');
    const fechaFormateada = `${dia}/${mes}/${año}`;
    const rawMobileKm = parseNum(getDeepStat(['km', 'distancia_km', 'distanciaKm', 'distancia_recorrida']));
    const distKmViaje = (rawMobileKm > 0)
      ? rawMobileKm
      : ((metricasGpxCanonico && metricasGpxCanonico.distanciaKm > 0) ? metricasGpxCanonico.distanciaKm : 0);
    const duracionViaje = getDeepStat(['tiempoEmpleado', 'duracion_formateada', 'duracionFormateada', 'duracion_total', 'tiempo_total']) || '00:00:00';
    const nombreViaje = `${destinoCompleto} - ${fechaFormateada} - ${distKmViaje} km`;




    console.log('📝 Nombre del viaje:', nombreViaje);
    console.log('=====================================\n');

    // ========================================================================
    // 4. CREAR VIAJE O USAR EXISTENTE
    // ========================================================================
    console.log('\n📁 Determinando viaje (nuevo o reutilizando existente)...');

    let viajeExistente = null;
    if (viajeIdReq) {
      const vId = parseInt(viajeIdReq, 10);
      if (!isNaN(vId) && vId > 0) {
        viajeExistente = await new Promise((resolve) => {
          db.get('SELECT * FROM viajes WHERE id = ?', [vId], (err, row) => resolve(row || null));
        });
        if (viajeExistente) {
          viajeId = viajeExistente.id;
          console.log(`✅ [IMPORT] Reutilizando viaje existente ID ${viajeId}: "${viajeExistente.nombre}"`);
        }
      }
    }

    if (!viajeId) {
      viajeId = await new Promise((resolve, reject) => {
        db.run(
          `INSERT INTO viajes (nombre, destino, fecha_inicio, fecha_fin, descripcion) 
            VALUES (?, ?, ?, ?, ?)`,
          [
            nombreViaje,
            destinoCompleto,
            fechaRecorridoReal,
            fechaRecorridoReal,
            `Tracking importado desde AudioPhotoApp - ${distKmViaje} km - ${duracionViaje}`
          ],
          function (err) {
            if (err) return reject(err);
            console.log('✅ Viaje creado con ID:', this.lastID);
            console.log('   Nombre:', nombreViaje);
            resolve(this.lastID);
          }
        );
      });
    } else if (viajeExistente) {
      // Si el viaje ya existía, ampliar fechas límite si la actividad está fuera de rango
      let fIni = viajeExistente.fecha_inicio;
      let fFin = viajeExistente.fecha_fin;
      let changed = false;
      if (fechaRecorridoReal && (!fIni || fechaRecorridoReal < fIni)) {
        fIni = fechaRecorridoReal;
        changed = true;
      }
      if (fechaRecorridoReal && (!fFin || fechaRecorridoReal > fFin)) {
        fFin = fechaRecorridoReal;
        changed = true;
      }
      if (changed) {
        db.run('UPDATE viajes SET fecha_inicio = ?, fecha_fin = ? WHERE id = ?', [fIni, fFin, viajeId]);
        console.log(`📅 Rango de fechas del viaje ${viajeId} actualizado: ${fIni} a ${fFin}`);
      }
    }

    // ========================================================================
    // 5. ITINERARIO: REUTILIZAR SI YA EXISTE PARA ESTE DÍA O CREAR UNO NUEVO
    // ========================================================================
    console.log('\n📅 Buscando o creando itinerario...');

    const horaInicioItinerario = '00:00';
    const horaFinItinerario = '23:59';

    const horaInicioActividad = manifestData.estadisticas?.horaInicio || manifestData.hora_inicio || '00:00';
    const horaFinActividad = manifestData.estadisticas?.horaFin || manifestData.hora_fin || '23:59';

    console.log(`✅ Horas extraídas del manifest (datos REALES):`);
    console.log(`  Actividad inicio: ${horaInicioActividad}`);
    console.log(`  Actividad fin: ${horaFinActividad}`);
    console.log(`⏰ Itinerario (siempre): ${horaInicioItinerario} - ${horaFinItinerario}`);

    const TIPO_VIAJE_MAP = {
      'walking': 'naturaleza',
      'running': 'naturaleza',
      'bicycle': 'naturaleza',
      'car': 'urbana'
    };

    const tipoViaje = TIPO_VIAJE_MAP[manifestData.perfil_transporte?.id] || 'naturaleza';

    // Buscar si ya existe un itinerario para este viaje en esta fecha
    itinerarioId = await new Promise((resolve) => {
      db.get(
        `SELECT id FROM ItinerarioGeneral WHERE viajePrevistoId = ? AND fechaInicio = ? LIMIT 1`,
        [viajeId, fechaRecorridoReal],
        (err, row) => resolve(row ? row.id : null)
      );
    });

    if (itinerarioId) {
      console.log(`✅ [IMPORT] Reutilizando itinerario existente ID ${itinerarioId} para el viaje ${viajeId} en la fecha ${fechaRecorridoReal}`);
    } else {
      itinerarioId = await new Promise((resolve, reject) => {
        db.run(
          `INSERT INTO ItinerarioGeneral 
            (viajePrevistoId, fechaInicio, fechaFin, duracionDias, destinosPorDia, 
              descripcionGeneral, horaInicio, horaFin, tipoDeViaje) 
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            viajeId,
            fechaRecorridoReal,
            fechaRecorridoReal,
            1,
            destinoCompleto,
            `Recorrido de ${distKmViaje} km en ${duracionViaje}`,
            horaInicioItinerario,
            horaFinItinerario,
            tipoViaje
          ],
          function (err) {
            if (err) return reject(err);
            console.log('✅ Itinerario creado con ID:', this.lastID);
            resolve(this.lastID);
          }
        );
      });
    }

    // ========================================================================
    // 6. CREAR ACTIVIDAD
    // ========================================================================
    console.log('\n🏃 Creando actividad...');

    // Extraer datos con prioridades y alias
    const rawDistKm = parseNum(getDeepStat(['km', 'distancia_km', 'distanciaKm', 'distancia_recorrida']));
    // Dar prioridad a la distancia filtrada del móvil sobre la suma bruta del GPX (evita inflar kilometraje por deriva GPS en pausas)
    const distKm = (rawDistKm && rawDistKm > 0) ? rawDistKm : ((metricasGpxCanonico && metricasGpxCanonico.distanciaKm > 0) ? metricasGpxCanonico.distanciaKm : 0);
    const duracionFmt = getDeepStat(['tiempoEmpleado', 'duracion_formateada', 'duracionFormateada', 'duracion_total', 'tiempo_total']) || '00:00:00';
    const rawVelMedia = parseNum(getDeepStat(['velocidadMedia', 'velocidad_media_kmh', 'velocidadMediaKmh', 'velocidad_media', 'v_media']));
    const velMax = parseNum(getDeepStat(['velocidadMaxima', 'velocidad_maxima_kmh', 'velocidadMaximaKmh', 'velocidad_maxima', 'v_maxima']));
    const velMin = parseNum(getDeepStat(['velocidadMinima', 'velocidad_minima_kmh', 'velocidadMinimaKmh', 'velocidad_minima', 'v_minima']));
    const cals = parseInt(parseNum(getDeepStat(['calorias', 'calories', 'cals']))) || 0;
    const pasos = parseInt(getDeepStat(['pasos', 'pasos_estimados', 'pasosEstimados', 'num_pasos'])) || 0;
    const distMetros = (rawDistKm && rawDistKm > 0) ? (parseInt(getDeepStat(['distanciaMetros', 'distancia_metros'])) || Math.round(distKm * 1000)) : ((metricasGpxCanonico && metricasGpxCanonico.distanciaMetros > 0) ? metricasGpxCanonico.distanciaMetros : Math.round(distKm * 1000));
    const duracionSegs = (metricasGpxCanonico && metricasGpxCanonico.duracionSegundos > 0) ? metricasGpxCanonico.duracionSegundos : (parseInt(getDeepStat(['duracionSegundos', 'duracion_segundos', 'duracionEfectivaSegundos', 'segundos_totales'])) || 0);
    const velMedia = (distKm > 0 && duracionSegs > 0)
      ? parseFloat((distKm / (duracionSegs / 3600)).toFixed(2))
      : rawVelMedia;
    const ptsGPS = (metricasGpxCanonico && metricasGpxCanonico.puntos > 0) ? metricasGpxCanonico.puntos : (parseInt(getDeepStat(['numeroPuntos', 'puntosGPS', 'puntos_gps', 'numero_puntos', 'num_puntos'])) || 0);

    // ✨ Perfil de transporte (puede ser objeto o ID)
    const rawTransporte = getDeepStat(['perfilTransporte', 'perfil_transporte']);
    const perfilTransporteId = (typeof rawTransporte === 'object' && rawTransporte !== null)
      ? rawTransporte.id
      : (rawTransporte || 'unknown');

    // ✨ Desglose por transporte (lo sacamos preferiblemente de estadisticas.json)
    const desglose = getDeepStat(['desgloseTransporte']) || [];
    let desgloseTxt = '';
    if (desglose.length > 0) {
      desgloseTxt = '\n🚲 Desglose transporte:';
      desglose.forEach(d => {
        const dKm = d.km || d.distancia_km || d.distanciaKm || (d.distancia_metros ? (d.distancia_metros / 1000).toFixed(2) : (d.distanciaMetros / 1000).toFixed(2));
        const dDur = d.duracion_formateada || d.duracionFormateada || d.tiempoEmpleado || d.tiempo || d.duracion;
        desgloseTxt += `\n  - ${d.nombre}: ${dKm} km (${dDur})`;
      });
    }

    const descripcionActividad = `Distancia: ${distKm} km
  Duración: ${duracionFmt}
  Velocidad media: ${velMedia} km/h
  Calorías: ${cals} kcal
  Pasos: ${pasos}${desgloseTxt}`;

    let rutaGpxCompleto = null;
    let rutaMapaCompleto = null;
    let rutaManifest = null;
    let rutaEstadisticas = null;
    let rutaVisualSession = null;

    let fechaCreacionActividad;
    let fechaActualizacionActividad = new Date().toISOString();

    console.log('\n📅 Determinando fecha de creación de la actividad...');

    if (manifestData.multimedia && manifestData.multimedia.length > 0) {
      const primerMedia = manifestData.multimedia[0];

      if (primerMedia.timestamp) {
        const d = new Date(primerMedia.timestamp);
        if (!isNaN(d.getTime())) {
          fechaCreacionActividad = d.toISOString();
          console.log('✅ [PRIORIDAD 1] Usando timestamp del primer media:', fechaCreacionActividad);
        }
      }

      if (!fechaCreacionActividad && primerMedia.archivo) {
        const matchFoto = primerMedia.archivo.match(/(\d{4})(\d{2})(\d{2})_?(\d{2})(\d{2})(\d{2})/);
        if (matchFoto) {
          const [_, y, m, d, h, min, s] = matchFoto;
          fechaCreacionActividad = new Date(Date.UTC(
            parseInt(y), parseInt(m) - 1, parseInt(d),
            parseInt(h), parseInt(min), parseInt(s)
          )).toISOString();
          console.log('✅ [PRIORIDAD 1B] Usando fecha del PRIMER ARCHIVO MULTIMEDIA:', fechaCreacionActividad);
          console.log('   Archivo:', primerMedia.archivo);
        } else {
          const match13 = primerMedia.archivo.match(/(\d{13})/);
          if (match13) {
            fechaCreacionActividad = new Date(parseInt(match13[1])).toISOString();
            console.log('✅ [PRIORIDAD 1C] Usando timestamp (13 dígitos) del archivo:', fechaCreacionActividad);
          }
        }
      }
    }

    if (!fechaCreacionActividad) {
      console.log('⚠️ No hay multimedia o fecha en multimedia, extrayendo del nombre del manifest...');

      const matchFormato1 = manifestData.nombre ? manifestData.nombre.match(/(\d{2})_(\d{2})_(\d+)/) : null;
      const matchFormato2 = manifestData.nombre ? manifestData.nombre.match(/(\d{4})(\d{2})(\d{2})_?(\d{2})(\d{2})(\d{2})/) : null;
      const matchFormatoYMD = manifestData.nombre ? manifestData.nombre.match(/(\d{4})(\d{2})(\d{2})/) : null;

      if (matchFormato2) {
        const [_, y, m, d, h, min, s] = matchFormato2;
        fechaCreacionActividad = new Date(Date.UTC(
          parseInt(y), parseInt(m) - 1, parseInt(d),
          parseInt(h), parseInt(min), parseInt(s)
        )).toISOString();
        console.log('✅ [PRIORIDAD 2A] Nombre YYYYMMDD_HHMMSS:', fechaCreacionActividad);
      } else if (matchFormato1) {
        const [_, d, m, timestamp] = matchFormato1;
        const año = new Date().getFullYear();
        fechaCreacionActividad = new Date(Date.UTC(
          año, parseInt(m) - 1, parseInt(d), 12, 0, 0
        )).toISOString();
        console.log('✅ [PRIORIDAD 2B] Nombre DD_MM_timestamp:', fechaCreacionActividad);
      } else if (matchFormatoYMD) {
        const [_, y, m, d] = matchFormatoYMD;
        fechaCreacionActividad = new Date(Date.UTC(
          parseInt(y), parseInt(m) - 1, parseInt(d), 12, 0, 0
        )).toISOString();
        console.log('✅ [PRIORIDAD 2C] Nombre YYYYMMDD:', fechaCreacionActividad);
      } else if (manifestData.fecha || manifestData.fecha_inicio) {
        const fStr = manifestData.fecha || manifestData.fecha_inicio;
        fechaCreacionActividad = new Date(fStr.includes('T') ? fStr : `${fStr}T12:00:00Z`).toISOString();
        console.log('✅ [PRIORIDAD 2D] Usando fecha/fecha_inicio:', fechaCreacionActividad);
      } else if (manifestData.fecha_exportacion) {
        fechaCreacionActividad = new Date(manifestData.fecha_exportacion).toISOString();
        console.log('⚠️ [PRIORIDAD 3] Usando fecha_exportacion:', fechaCreacionActividad);
      } else {
        fechaCreacionActividad = (fechaRecorridoReal ? new Date(`${fechaRecorridoReal}T12:00:00Z`) : new Date()).toISOString();
        console.log('⚠️ [FALLBACK] Usando fecha alternativa:', fechaCreacionActividad);
      }
    }
    console.log('📝 FECHA FINAL ACTIVIDAD:', fechaCreacionActividad);
    console.log('=====================================\n');

    actividadId = await new Promise((resolve, reject) => {
      db.run(
        `INSERT INTO actividades 
          (viajePrevistoId, itinerarioId, tipoActividadId, nombre, descripcion, horaInicio, horaFin,
          distanciaKm, distanciaMetros, duracionSegundos, duracionFormateada, 
          velocidadMediaKmh, velocidadMaximaKmh, velocidadMinimaKmh, 
          calorias, pasosEstimados, puntosGPS, perfilTransporte,
          rutaGpxCompleto, rutaMapaCompleto, rutaManifest, rutaEstadisticas, rutaVisualSession,
          distanciaGpsOriginal, pasosGpsOriginal,
          fechaCreacion, fechaActualizacion) 
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          viajeId,
          itinerarioId,
          tipoActividadId,
          `${manifestData.nombre} - ${manifestData.perfil_transporte?.nombre || 'Actividad'}`,
          descripcionActividad,
          horaInicioActividad,
          horaFinActividad,
          distKm,
          distMetros,
          duracionSegs,
          duracionFmt,
          velMedia,
          velMax,
          velMin,
          cals,
          pasos,
          ptsGPS,
          perfilTransporteId,
          rutaGpxCompleto,
          rutaMapaCompleto,
          rutaManifest,
          rutaEstadisticas,
          rutaVisualSession,
          distKm,
          pasos,
          fechaCreacionActividad,
          fechaActualizacionActividad
        ],
        function (err) {
          if (err) return reject(err);
          console.log('✅ Actividad creada con ID:', this.lastID);
          console.log(`📊 Estadísticas guardadas:
      ✓ Distancia: ${distKm} km
      ✓ Velocidad media: ${velMedia} km/h
      ✓ Calorías: ${cals} kcal
      ✓ Pasos: ${pasos}`);
          resolve(this.lastID);
        }
      );
    });

    // ========================================================================
    // 7. CREAR ESTRUCTURA DE CARPETAS
    // ========================================================================
    console.log('\n📂 Creando estructura de carpetas...');

    const actividadPath = path.join(uploadsPath, `${viajeId}`, `${actividadId}`);
    const folders = ['fotos', 'videos', 'audios', 'gpx', 'mapas', 'metadata'];

    for (const folder of folders) {
      const folderPath = path.join(actividadPath, folder);
      if (!fs.existsSync(folderPath)) {
        fs.mkdirSync(folderPath, { recursive: true });
      }
    }
    console.log('✅ Estructura de carpetas creada');

    // ========================================================================
    // 8. PROCESAR MULTIMEDIA
    // ========================================================================
    console.log('\n📸 Procesando multimedia...');

    // 🔧 DEBUG: Ver todos los archivos que llegaron
    console.log('\n🔍 ARCHIVOS RECIBIDOS EN req.files:');
    req.files.forEach((f, idx) => {
      console.log(`  [${idx}] ${f.originalname}`);
    });
    console.log('');

    const usedFileIndices = new Set(); // ✨ Nuevo: Para evitar procesar el mismo archivo dos veces

    for (const media of manifestData.multimedia) {
      let fechaCreacionMedia = media.timestamp;

      console.log(`\n📸 Procesando media: ${media.nombre}`);

      const mediaTipoNorm = (media.tipo || '').toLowerCase().trim();

      // Mapeo robusto de carpetas y extensiones
      let tipoFolder = 'videos';
      let extensionMedia = 'mp4';
      let dbTipo = 'video'; // Para la base de datos (según constraint CHECK)

      if (mediaTipoNorm.includes('foto') || mediaTipoNorm.includes('imagen') || mediaTipoNorm.includes('image') || mediaTipoNorm.includes('photo')) {
        tipoFolder = 'fotos';
        extensionMedia = 'jpg';
        dbTipo = 'foto';
      } else if (mediaTipoNorm.includes('audio') || mediaTipoNorm.includes('sonido') || mediaTipoNorm.includes('recording') || mediaTipoNorm.includes('voice')) {
        tipoFolder = 'audios';
        extensionMedia = 'wav';
        dbTipo = 'audio';
      }

      let nombreCompletoMedia = media.nombre;
      const isAlreadyAudioWithExt = dbTipo === 'audio' && (
        nombreCompletoMedia.toLowerCase().endsWith('.aac') ||
        nombreCompletoMedia.toLowerCase().endsWith('.m4a') ||
        nombreCompletoMedia.toLowerCase().endsWith('.mp3') ||
        nombreCompletoMedia.toLowerCase().endsWith('.wav') ||
        nombreCompletoMedia.toLowerCase().endsWith('.ogg')
      );
      if (!isAlreadyAudioWithExt && !nombreCompletoMedia.toLowerCase().endsWith('.' + extensionMedia)) {
        nombreCompletoMedia += '.' + extensionMedia;
      }

      // Usar findIndex para poder guardar el índice del archivo usado
      const mediaFileIndex = req.files.findIndex((f, index) => {
        if (usedFileIndices.has(index)) return false; // Saltarse archivos ya usados

        const baseName = path.basename(decodeURIComponent(f.originalname));
        return baseName.toLowerCase() === nombreCompletoMedia.toLowerCase();
      });

      let mediaFile = null;
      let mediaFilePath = null;
      let mediaFileName = null;

      if (mediaFileIndex !== -1) {
        mediaFile = req.files[mediaFileIndex];
        usedFileIndices.add(mediaFileIndex);
        mediaFilePath = mediaFile.path;
        mediaFileName = path.basename(decodeURIComponent(mediaFile.originalname));
      } else if (dbTipo === 'video' && mtpVideosList.length > 0) {
        const mtpMatch = mtpVideosList.find(v => {
          if (v._used) return false;
          const vBase = path.basename(v.nombre || v.ruta).toLowerCase();
          const cleanVBase = vBase.replace(/\.[^.]+$/, '');
          const cleanMediaName = media.nombre.toLowerCase().replace(/\.[^.]+$/, '');
          return vBase === nombreCompletoMedia.toLowerCase() ||
                 cleanVBase === cleanMediaName ||
                 cleanVBase.includes(cleanMediaName) ||
                 cleanMediaName.includes(cleanVBase);
        });

        if (mtpMatch && fs.existsSync(mtpMatch.ruta)) {
          mtpMatch._used = true;
          mediaFilePath = mtpMatch.ruta;
          mediaFileName = path.basename(mtpMatch.nombre || mtpMatch.ruta);
          console.log(`📹 [MTP DYNAMICS] Coincidencia para media ${media.nombre}: ${mediaFileName}`);
        }
      }

      if (!mediaFilePath) {
        console.warn(`⚠️ Archivo no encontrado para media item: ${media.nombre} (.${extensionMedia})`);
        continue;
      }

      // RESOLUCIÓN ROBUSTA DE FECHAS (Prioridad: 1. EXIF para fotos, 2. Manifest timestamp válido, 3. Epoch en nombre, 4. YYYYMMDD_HHMMSS)
      const isValidDateStr = (str) => {
        if (!str) return false;
        const d = new Date(str);
        const y = d.getFullYear();
        return !isNaN(d.getTime()) && y >= 2000 && y <= 2100;
      };

      const fileToReadExif = mediaFile?.path || mediaFilePath;
      let fechaResuelta = null;

      // 1. PRIORIDAD MÁXIMA: Si viene timestamp válido en el manifest (Tiempo real UTC generado por la app durante el tracking)
      if (isValidDateStr(media.timestamp)) {
        fechaResuelta = new Date(media.timestamp).toISOString();
        console.log(`✅ [MANIFEST] Usando timestamp real del manifest: ${fechaResuelta}`);
      }

      // 2. EXIF para fotos (fallback si no vino en manifest)
      if (!fechaResuelta && media.tipo === 'foto' && fileToReadExif && fs.existsSync(fileToReadExif)) {
        try {
          const buffer = fs.readFileSync(fileToReadExif);
          const parser = ExifParser.create(buffer);
          const exifData = parser.parse();
          if (exifData.tags?.DateTimeOriginal) {
            const dt = exifData.tags.DateTimeOriginal;
            if (typeof dt === 'number') {
              fechaResuelta = new Date(dt * 1000).toISOString();
            } else if (typeof dt === 'string') {
              const dateStr = dt.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3').replace(' ', 'T');
              fechaResuelta = new Date(dateStr).toISOString();
            }
            console.log(`✅ [EXIF] Fecha extraída: ${fechaResuelta}`);
          }
        } catch (exifErr) {
          console.log(`⚠️ No se pudo leer EXIF: ${exifErr.message}`);
        }
      }

      // 3. Si no hay fecha aún, intentar extraer del nombre de archivo
      if (!fechaResuelta) {
        const fileTargetName = media.archivo || media.nombre || mediaFileName || '';

        // a) Epoch de 13 dígitos (ej. recording-1789981231954..., JPEG_178998..., 178998...)
        const matchEpoch = fileTargetName.match(/(?:recording-|^|_|JPEG_|VID_)(\d{13})/);
        if (matchEpoch) {
          const epochVal = parseInt(matchEpoch[1], 10);
          if (epochVal > 946684800000 && epochVal < 4102444800000) { // 2000 a 2100
            fechaResuelta = new Date(epochVal).toISOString();
            console.log(`✅ [EPOCH 13] Fecha de nombre: ${fechaResuelta}`);
          }
        }

        // b) Formato estricto YYYYMMDD_HHMMSS (requiere separador y rangos válidos)
        if (!fechaResuelta) {
          const matchDateFmt = fileTargetName.match(/(\d{4})[-_]?(\d{2})[-_]?(\d{2})[T_](\d{2})[-_]?(\d{2})[-_]?(\d{2})/);
          if (matchDateFmt) {
            const [_, y, m, d, h, min, s] = matchDateFmt;
            const numY = parseInt(y, 10), numM = parseInt(m, 10), numD = parseInt(d, 10);
            const numH = parseInt(h, 10), numMin = parseInt(min, 10), numS = parseInt(s, 10);
            if (numY >= 2000 && numY <= 2100 && numM >= 1 && numM <= 12 && numD >= 1 && numD <= 31 && numH <= 23 && numMin <= 59 && numS <= 59) {
              fechaResuelta = new Date(Date.UTC(numY, numM - 1, numD, numH, numMin, numS)).toISOString();
              console.log(`✅ [DATE FMT] Fecha del nombre: ${fechaResuelta}`);
            }
          }
        }
      }

      if (fechaResuelta) {
        fechaCreacionMedia = fechaResuelta;
      } else {
        console.warn(`⚠️ No se pudo determinar fecha precisa para ${media.nombre}, usando actual o fallback`);
        if (!fechaCreacionMedia) fechaCreacionMedia = new Date().toISOString();
      }

      const nombreBaseMedia = mediaFileName || path.basename(decodeURIComponent(mediaFile ? mediaFile.originalname : mediaFilePath));
      const destPath = path.join(actividadPath, tipoFolder, nombreBaseMedia);
      if (mediaFile && mediaFile.path && fs.existsSync(mediaFile.path)) {
        try { fs.renameSync(mediaFile.path, destPath); } catch (e) { fs.copyFileSync(mediaFile.path, destPath); }
      } else if (mediaFilePath && fs.existsSync(mediaFilePath)) {
        fs.copyFileSync(mediaFilePath, destPath);
        try { fs.unlinkSync(mediaFilePath); } catch (e) {}
      }

      const rutaRelativa = path.relative(uploadsPath, destPath).replace(/\\/g, '/');

      const metadatosMedia = {
        timestamp: fechaCreacionMedia,
        altitude: media.gps?.altitude || null,
        latitude: media.gps?.lat ?? media.lat ?? media.coordenadas?.lat ?? null,
        longitude: media.gps?.lng ?? media.lng ?? media.coordenadas?.lon ?? media.coordenadas?.lng ?? null,
        timestampDisplay: media.timestamp_display
      };

      // FIX DUPLICADOS 2026 — ON CONFLICT para import desde móvil
      const archivoId = await new Promise((resolve, reject) => {
        db.run(
          `INSERT INTO archivos 
            (actividadId, tipo, nombreArchivo, rutaArchivo, horaCaptura, geolocalizacion, metadatos, fechaCreacion) 
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(actividadId, nombreArchivo) DO NOTHING`,
          [
            actividadId,
            dbTipo,
            nombreBaseMedia,
            rutaRelativa,
            extraerHoraCapturaLocal(fechaCreacionMedia, nombreBaseMedia, media.timestamp_display),
            JSON.stringify({
              latitud: media.gps?.lat ?? media.lat ?? media.coordenadas?.lat ?? null,
              longitud: media.gps?.lng ?? media.lng ?? media.coordenadas?.lon ?? media.coordenadas?.lng ?? null,
              altitud: media.gps?.altitude || 0
            }),
            JSON.stringify(metadatosMedia),
            fechaCreacionMedia
          ],
          function (err) {
            if (err) return reject(err);
            resolve(this.lastID);
          }
        );
      });

      archivosCreados.push({ id: archivoId, nombre: path.basename(decodeURIComponent(mediaFile.originalname)) });
      console.log(`✅ ${media.tipo} procesado: ${media.nombre}`);
      console.log(`   Fecha guardada: ${fechaCreacionMedia}`);

      // AUDIO ASOCIADO (MODIFIED)
      let audioFile = null;
      let audioFileName = null;

      // Solo buscar audio asociado si el item principal NO es un audio
      if (dbTipo !== 'audio') {
        const baseName = media.nombre;
        const nameWithoutExt = baseName.includes('.') ? baseName.split('.').slice(0, -1).join('.') : baseName;

        // 1. Intentar desde el manifest (media.audio)
        if (media.audio) {
          const expectedAudioName = path.basename(media.audio);
          const idx = req.files.findIndex((f, i) => !usedFileIndices.has(i) && f.originalname === expectedAudioName);
          if (idx !== -1) {
            audioFile = req.files[idx];
            usedFileIndices.add(idx);
          }
        }

        // 2. Fallback: Buscar por nombre coincidente
        if (!audioFile) {
          const idx = req.files.findIndex((f, i) => {
            if (usedFileIndices.has(i)) return false;
            const fName = path.basename(decodeURIComponent(f.originalname));
            return (fName === `${nameWithoutExt}.wav` || fName === `${nameWithoutExt}.mp3` ||
              fName === `${baseName}.wav` || fName === `${baseName}.mp3`);
          });

          if (idx !== -1) {
            audioFile = req.files[idx];
            usedFileIndices.add(idx);
            console.log(`   ✓ Audio asociado encontrado por coincidencia de nombre: ${audioFile.originalname}`);
          }
        }

        if (audioFile) {
          audioFileName = path.basename(decodeURIComponent(audioFile.originalname));
        }
      }

      if (audioFile && audioFileName) {
        const audioDestPath = path.join(actividadPath, 'audios', audioFileName);
        fs.renameSync(audioFile.path, audioDestPath);
        const audioRutaRelativa = path.relative(uploadsPath, audioDestPath).replace(/\\/g, '/');

        await new Promise((resolve, reject) => {
          db.run(
            `INSERT INTO archivos_asociados 
              (archivoPrincipalId, tipo, nombreArchivo, rutaArchivo, fechaCreacion) 
              VALUES (?, ?, ?, ?, ?)`,
            [archivoId, 'audio', audioFileName, audioRutaRelativa, new Date().toISOString()],
            function (err) {
              if (err) return reject(err);
              resolve();
            }
          );
        });
        console.log(`  🎤 Audio asociado: ${audioFileName}`);
      }
      // GPX INDIVIDUAL
      let gpxFile = null;
      let gpxFileName = `${media.nombre}.gpx`;

      // PRIORIDAD 1: Buscar por nombre exacto
      const gpxIdxExact = req.files.findIndex((f, i) => !usedFileIndices.has(i) && path.basename(f.originalname) === gpxFileName);
      if (gpxIdxExact !== -1) {
        gpxFile = req.files[gpxIdxExact];
        usedFileIndices.add(gpxIdxExact);
        console.log(`   ✓ [EXACTO] GPX encontrado: "${gpxFile.originalname}"`);
      }

      // PRIORIDAD 2: Si no encuentra exacto, buscar por patrón
      if (!gpxFile) {
        const baseName = media.nombre.includes('.') ? media.nombre.split('.')[0] : media.nombre;
        const gpxIdxPattern = req.files.findIndex((f, i) => {
          if (usedFileIndices.has(i)) return false;
          const fName = path.basename(decodeURIComponent(f.originalname));
          const fBaseName = path.basename(fName, '.gpx');
          return fName.endsWith('.gpx') && fBaseName.startsWith(baseName);
        });

        if (gpxIdxPattern !== -1) {
          gpxFile = req.files[gpxIdxPattern];
          usedFileIndices.add(gpxIdxPattern);
          console.log(`   ✓ [PATRÓN] GPX encontrado: ${gpxFile.originalname}`);
        }
      }

      if (gpxFile) {
        gpxFileName = path.basename(decodeURIComponent(gpxFile.originalname));
        console.log(`  ✅ GPX encontrado: ${gpxFileName}`);

        const gpxDestPath = path.join(actividadPath, 'gpx', gpxFileName);
        fs.renameSync(gpxFile.path, gpxDestPath);
        const gpxRutaRelativa = path.relative(uploadsPath, gpxDestPath).replace(/\\/g, '/');

        await new Promise((resolve, reject) => {
          db.run(
            `INSERT INTO archivos_asociados 
        (archivoPrincipalId, tipo, nombreArchivo, rutaArchivo, fechaCreacion) 
        VALUES (?, ?, ?, ?, ?)`,
            [archivoId, 'gpx', gpxFileName, gpxRutaRelativa, new Date().toISOString()],
            function (err) {
              if (err) return reject(err);
              resolve();
            }
          );
        });
        console.log(`  ✅ GPX individual asociado correctamente`);
      } else {
        console.warn(`  ❌ NO SE ENCONTRÓ GPX para media: ${media.nombre}`);
        console.warn(`     GPX disponibles en req.files:`);
        req.files.filter(f => f.originalname.endsWith('.gpx')).forEach((f, idx) => {
          console.warn(`       [${idx + 1}] ${f.originalname}`);
        });
      }

      // MAPA PNG INDIVIDUAL
      let mapaFile = null;

      // PRIORIDAD 1: Nombre exacto esperado
      const pngIdxExact = req.files.findIndex((f, i) => !usedFileIndices.has(i) && path.basename(f.originalname) === `${media.nombre}.png`);
      if (pngIdxExact !== -1) {
        mapaFile = req.files[pngIdxExact];
        usedFileIndices.add(pngIdxExact);
        console.log(`   ✓ [EXACTO] PNG encontrado: "${mapaFile.originalname}"`);
      }

      // PRIORIDAD 2: Si no encuentra con nombre exacto, buscar por patrón
      if (!mapaFile) {
        const pngIdxPattern = req.files.findIndex((f, i) => {
          if (usedFileIndices.has(i)) return false;
          const baseName = path.basename(f.originalname);
          const prefijo = media.nombre.split('_').slice(0, 3).join('_');
          return baseName.endsWith('.png') && baseName.startsWith(prefijo);
        });

        if (pngIdxPattern !== -1) {
          mapaFile = req.files[pngIdxPattern];
          usedFileIndices.add(pngIdxPattern);
          console.log(`   ✓ [PATRÓN] PNG encontrado: ${mapaFile.originalname}`);
        }
      }

      if (mapaFile) {
        console.log(`  ✅ PNG encontrado: ${mapaFile.originalname}`);
        const mapaDestPath = path.join(actividadPath, 'mapas', path.basename(mapaFile.originalname));
        fs.renameSync(mapaFile.path, mapaDestPath);
        const mapaRutaRelativa = path.relative(uploadsPath, mapaDestPath).replace(/\\/g, '/');

        await new Promise((resolve, reject) => {
          db.run(
            `INSERT INTO archivos_asociados 
              (archivoPrincipalId, tipo, nombreArchivo, rutaArchivo, fechaCreacion) 
              VALUES (?, ?, ?, ?, ?)`,
            [archivoId, 'mapa_ubicacion', path.basename(decodeURIComponent(mapaFile.originalname)), mapaRutaRelativa, new Date().toISOString()],
            function (err) {
              if (err) return reject(err);
              resolve();
            }
          );
        });
        console.log(`  🗺️ Mapa PNG individual asociado: ${mapaFile.originalname}`);
      } else {
        console.warn(`  ❌ NO SE ENCONTRÓ PNG para: ${media.nombre}`);
        console.warn(`     PNG disponibles en req.files:`);
        req.files.filter(f => f.originalname.endsWith('.png')).forEach(f => {
          console.warn(`       - ${f.originalname}`);
        });
      }
    }

    // ========================================================================
    // 8.1 PROCESAR VÍDEOS MTP RESTANTES (MODO DYNAMICS)
    // ========================================================================
    if (mtpVideosList && mtpVideosList.length > 0) {
      console.log('\n📹 [MTP DYNAMICS] Procesando vídeos MTP adicionales...');
      for (const extraMtp of mtpVideosList) {
        if (extraMtp._used || !fs.existsSync(extraMtp.ruta)) continue;
        const extraName = path.basename(extraMtp.nombre || extraMtp.ruta);
        const extraDestPath = path.join(actividadPath, 'videos', extraName);
        fs.copyFileSync(extraMtp.ruta, extraDestPath);
        try { fs.unlinkSync(extraMtp.ruta); } catch (e) {}

        const rutaRelativa = path.relative(uploadsPath, extraDestPath).replace(/\\/g, '/');

        let fechaCreacionVideo = null;
        const match13 = extraName.match(/(\d{13})/);
        if (match13) {
          try {
            fechaCreacionVideo = new Date(parseInt(match13[1], 10)).toISOString();
          } catch (e) {}
        }
        if (!fechaCreacionVideo) {
          const matchYMD = extraName.match(/(?:VIDEO_|VID_|^)(\d{4})(\d{2})(\d{2})_?(\d{2})(\d{2})(\d{2})/);
          if (matchYMD) {
            const [_, y, m, d, h, min, s] = matchYMD;
            fechaCreacionVideo = new Date(Date.UTC(parseInt(y), parseInt(m) - 1, parseInt(d), parseInt(h), parseInt(min), parseInt(s))).toISOString();
          }
        }
        if (!fechaCreacionVideo) {
          fechaCreacionVideo = fechaRecorridoReal ? `${fechaRecorridoReal}T12:00:00Z` : new Date().toISOString();
        }

        const horaCaptura = extraerHoraCapturaLocal(fechaCreacionVideo, extraName);

        const metadatosVideo = {
          timestamp: fechaCreacionVideo,
          altitude: null,
          latitude: null,
          longitude: null,
          origen: extraMtp.origen || 'DCIM/AudioPhotoApp/videos'
        };

        const extraArchivoId = await new Promise((resolve, reject) => {
          db.run(
            `INSERT INTO archivos 
              (actividadId, tipo, nombreArchivo, rutaArchivo, horaCaptura, geolocalizacion, metadatos, fechaCreacion) 
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(actividadId, nombreArchivo) DO NOTHING`,
            [
              actividadId,
              'video',
              extraName,
              rutaRelativa,
              horaCaptura,
              JSON.stringify({ latitud: null, longitud: null, altitud: 0 }),
              JSON.stringify(metadatosVideo),
              fechaCreacionVideo
            ],
            function (err) {
              if (err) return reject(err);
              resolve(this.lastID);
            }
          );
        });

        if (extraArchivoId) {
          archivosCreados.push({ id: extraArchivoId, nombre: extraName });
        }
        console.log(`📹 [MTP DYNAMICS] Vídeo extra incorporado a actividad: ${extraName}`);
      }
    }

    // ========================================================================
    // 9. PROCESAR ARCHIVOS GENERALES (SOLO EN actividades, NO en archivos_asociados)
    // ========================================================================
    console.log('\n📋 Procesando archivos generales...');

    // GPX DEL RELOJ (SI VIENE INCLUIDO) - MÁXIMA PRECISIÓN
    const watchGpxFile = req.files.find(f => {
      const b = path.basename(decodeURIComponent(f.originalname));
      return b === 'recorrido_reloj.gpx' || b === 'recorrido_mifitness.gpx';
    });
    if (watchGpxFile) {
      const watchGpxDest = path.join(actividadPath, 'gpx', 'recorrido_reloj.gpx');
      fs.renameSync(watchGpxFile.path, watchGpxDest);
      if (modoGpxImportacion === 'reloj' || (!regularGpxUploaded && modoGpxImportacion !== 'audiofoto' && modoGpxImportacion !== 'movil')) {
        rutaGpxCompleto = path.relative(uploadsPath, watchGpxDest).replace(/\\/g, '/');
      }
      console.log('⌚ GPX de alta precisión del reloj procesado (guardado en actividades/gpx/recorrido_reloj.gpx)');

      // 🕒 Normalización automática de marcas temporales de Mi Fitness / Reloj Xiaomi
      try {
        const gpxContent = fs.readFileSync(watchGpxDest, 'utf8');
        const fixedContent = normalizarTimestampsGpxRelojContenido(gpxContent, horaInicioActividad, fechaRecorridoReal);
        if (fixedContent !== gpxContent) {
          fs.writeFileSync(watchGpxDest, fixedContent, 'utf8');
        }
      } catch (errNorm) {
        console.warn('⚠️ Error normalizando GPX del reloj:', errNorm.message);
      }
    }

    // GPX COMPLETO - SOLO en actividades
    const gpxFile = req.files.find(f => path.basename(decodeURIComponent(f.originalname)) === 'recorrido.gpx');
    if (gpxFile) {
      const gpxDest = path.join(actividadPath, 'gpx', 'recorrido.gpx');
      if (modoGpxImportacion === 'hibrido' && gpxHibridoGenerado) {
        const movilBackupDest = path.join(actividadPath, 'gpx', 'recorrido_movil_original.gpx');
        fs.renameSync(gpxFile.path, movilBackupDest);
        fs.writeFileSync(gpxDest, gpxHibridoGenerado, 'utf8');
        rutaGpxCompleto = path.relative(uploadsPath, gpxDest).replace(/\\/g, '/');
        console.log('🔀 [GPX HÍBRIDO] Guardado como recorrido canónico en actividades/gpx/recorrido.gpx (original móvil en recorrido_movil_original.gpx)');
      } else {
        fs.renameSync(gpxFile.path, gpxDest);
        if (modoGpxImportacion === 'audiofoto' || modoGpxImportacion === 'movil' || !rutaGpxCompleto) {
          rutaGpxCompleto = path.relative(uploadsPath, gpxDest).replace(/\\/g, '/');
          console.log('📱 [GPX AUDIO-FOTO] Guardado como recorrido canónico en actividades/gpx/recorrido.gpx');
        } else {
          console.log('✅ GPX del recorrido procesado (guardado en actividades)');
        }
      }
    }

    // PNG COMPLETO - SOLO en actividades
    const pngFile = req.files.find(f => path.basename(decodeURIComponent(f.originalname)) === 'mapa.png');
    if (pngFile) {
      const pngDest = path.join(actividadPath, 'mapas', 'mapa.png');
      fs.renameSync(pngFile.path, pngDest);
      rutaMapaCompleto = path.relative(uploadsPath, pngDest).replace(/\\/g, '/');
      console.log('✅ Mapa PNG general procesado (guardado en actividades)');
    }

    // MANIFEST - SOLO en actividades
    const manifestDest = path.join(actividadPath, 'metadata', 'manifest.json');
    fs.renameSync(manifestFile.path, manifestDest);
    rutaManifest = path.relative(uploadsPath, manifestDest).replace(/\\/g, '/');
    console.log('✅ Manifest procesado (guardado en actividades)');

    // ESTADÍSTICAS - SOLO en actividades
    const statsFile = req.files.find(f => path.basename(decodeURIComponent(f.originalname)) === 'estadisticas.json');
    if (statsFile) {
      const statsDest = path.join(actividadPath, 'metadata', 'estadisticas.json');
      fs.renameSync(statsFile.path, statsDest);
      rutaEstadisticas = path.relative(uploadsPath, statsDest).replace(/\\/g, '/');
      console.log('✅ Estadísticas procesadas (guardado en actividades)');

      // 🚀 Fase 3: Sincronización Canónica (Sobrescribir cálculos del servidor con datos del móvil preservando GPX real)
      try {
        const statsData = JSON.parse(fs.readFileSync(statsDest, 'utf8'));
        if (statsData.v === "1.0") {
          console.log('💎 [Fase 3] Contrato Canónico v1.0 detectado. Sincronizando datos...');
          const finalDistKm = (metricasGpxCanonico && metricasGpxCanonico.distanciaKm > 0) ? metricasGpxCanonico.distanciaKm : statsData.distancia_km;
          const finalDistM = (metricasGpxCanonico && metricasGpxCanonico.distanciaMetros > 0) ? metricasGpxCanonico.distanciaMetros : statsData.distancia_m;
          const finalDurSecs = Math.round(statsData.tiempo_marcha_ms / 1000);
          const finalVel = (finalDurSecs > 0 && finalDistKm > 0) ? parseFloat((finalDistKm / (finalDurSecs / 3600)).toFixed(2)) : statsData.velocidad_media_kmh;

          await new Promise((resolve, reject) => {
            db.run(
              `UPDATE actividades SET 
                distanciaKm = ?, 
                distanciaMetros = ?, 
                duracionSegundos = ?, 
                duracionFormateada = ?, 
                velocidadMediaKmh = ?,
                pasosEstimados = ?,
                calorias = ?
              WHERE id = ?`,
              [
                finalDistKm,
                finalDistM,
                finalDurSecs,
                statsData.duracion_ui,
                finalVel,
                statsData.pasos_totales,
                statsData.calorias_kcal,
                actividadId
              ],
              (err) => err ? reject(err) : resolve()
            );
          });
          console.log(`✅ [Fase 3] Base de datos actualizada con la Verdad Canónica sincronizada (${finalDistKm} km, ${finalDistM} m)`);
        }
      } catch (err) {
        console.warn('⚠️ Error en Sincronización Canónica:', err.message);
      }
    }

    // ✨ NUEVO: VISUAL_SESSION.JSON - MODO ALTA FIDELIDAD
    const visualSessionFile = req.files.find(f => path.basename(decodeURIComponent(f.originalname)) === 'visual_session.json');
    if (visualSessionFile) {
      const visualSessionDest = path.join(actividadPath, 'metadata', 'visual_session.json');
      fs.renameSync(visualSessionFile.path, visualSessionDest);
      rutaVisualSession = path.relative(uploadsPath, visualSessionDest).replace(/\\/g, '/');
      console.log('✅ visual_session.json procesado (Modo Alta Fidelidad activado)');
    } else {
      console.log('⚠️ visual_session.json no encontrado (Modo Legacy activado)');
    }

    // ACTUALIZAR REFERENCIAS EN ACTIVIDADES
    console.log('\n📝 Actualizando referencias de archivos generales en actividades...');
    await new Promise((resolve, reject) => {
      db.run(
        `UPDATE actividades 
          SET rutaGpxCompleto = ?, rutaMapaCompleto = ?, rutaManifest = ?, rutaEstadisticas = ?, rutaVisualSession = ?, fechaActualizacion = ?
          WHERE id = ?`,
        [rutaGpxCompleto, rutaMapaCompleto, rutaManifest, rutaEstadisticas, rutaVisualSession, new Date().toISOString(), actividadId],
        (err) => {
          if (err) {
            console.warn('⚠️ Error actualizando rutas:', err.message);
            return reject(err);
          }
          console.log('✅ Rutas de archivos generales actualizadas EN ACTIVIDADES');
          console.log(`   📁 GPX completo: ${rutaGpxCompleto || 'N/A'}`);
          console.log(`   🗺️ Mapa completo: ${rutaMapaCompleto || 'N/A'}`);
          console.log(`   📋 Manifest: ${rutaManifest || 'N/A'}`);
          console.log(`   📊 Estadísticas: ${rutaEstadisticas || 'N/A'}`);
          console.log(`   🎨 Visual Session: ${rutaVisualSession || 'N/A'}`);
          resolve();
        }
      );
    });

    // ========================================================================
    // 10. LIMPIAR CARPETA TEMPORAL
    // ========================================================================
    const tempPath = path.join(uploadsPath, 'temp-imports');
    if (fs.existsSync(tempPath)) {
      fs.readdirSync(tempPath).forEach(file => {
        try {
          fs.unlinkSync(path.join(tempPath, file));
        } catch (err) {
          console.warn('⚠️ No se pudo eliminar archivo temporal:', file);
        }
      });
    }

    console.log('\n🏁 =============== IMPORTACIÓN COMPLETADA ===============');
    console.log(`✅ Viaje ID: ${viajeId}`);
    console.log(`✅ Itinerario ID: ${itinerarioId}`);
    console.log(`✅ Actividad ID: ${actividadId}`);
    console.log(`✅ Archivos importados: ${archivosCreados.length}`);

    // Sincronizar estadísticas totales y acumulativas del viaje completo
    try {
      await actualizarEstadisticasTotalesViaje(viajeId);
    } catch (eEst) {
      console.warn('⚠️ Error al actualizar estadísticas acumuladas del viaje:', eEst);
    }

    setTimeout(() => generarMiniaturasPendientes(), 1000);

    res.status(201).json({
      success: true,
      viajeId,
      itinerarioId,
      actividadId,
      mensaje: 'Importación exitosa',
      resumen: {
        fotos: manifestData.estadisticas.num_fotos,
        videos: manifestData.estadisticas.num_videos,
        audios: manifestData.estadisticas.num_audios,
        archivosCreados: archivosCreados.length
      }
    });

  } catch (error) {
    console.error('\n❌ =============== ERROR EN IMPORTACIÓN ===============');
    console.error('Error:', error.message);
    try {
      fs.writeFileSync(path.join(process.cwd(), 'import_error.log'), `[${new Date().toISOString()}] ${error.message}\n${error.stack}\n`, 'utf8');
    } catch (e) {}

    // ========================================================================
    // ROLLBACK: Revertir todos los cambios en caso de error
    // ========================================================================
    if (actividadId) {
      await new Promise(resolve => db.run('DELETE FROM actividades WHERE id = ?', [actividadId], () => resolve()));
      console.log('🔄 Actividad eliminada (rollback)');
    }
    if (itinerarioId) {
      await new Promise(resolve => db.run('DELETE FROM ItinerarioGeneral WHERE id = ?', [itinerarioId], () => resolve()));
      console.log('🔄 Itinerario eliminado (rollback)');
    }
    if (viajeId) {
      await new Promise(resolve => db.run('DELETE FROM viajes WHERE id = ?', [viajeId], () => resolve()));
      console.log('🔄 Viaje eliminado (rollback)');
    }

    // Eliminar archivos físicos
    if (viajeId && actividadId) {
      const actividadPath = path.join(uploadsPath, `${viajeId}`, `${actividadId}`);
      if (fs.existsSync(actividadPath)) {
        try {
          fs.rmSync(actividadPath, { recursive: true, force: true });
          console.log('🔄 Archivos físicos eliminados (rollback)');
        } catch (err) {
          console.warn('⚠️ Error eliminando archivos:', err.message);
        }
      }
    }

    // Limpiar archivos temporales
    if (req.files) {
      req.files.forEach(file => {
        try {
          if (fs.existsSync(file.path)) {
            fs.unlinkSync(file.path);
          }
        } catch (err) {
          console.warn('⚠️ No se pudo eliminar temporal:', file.originalname);
        }
      });
    }

    res.status(500).json({
      success: false,
      error: error.message,
      stack: error.stack,
      detalles: 'La importación falló y se revirtieron los cambios'
    });
  }
});

console.log('✅ Endpoint de importación registrado correctamente');

// ✅ AÑADIR: Manejador de errores de multer
app.use((error, req, res, next) => {
  // ✅ CRÍTICO: Asegurar que las cabeceras CORS estén presentes en las respuestas de error
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept, Origin, X-Requested-With, ngrok-skip-browser-warning');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }

  if (error instanceof multer.MulterError) {
    console.error('❌ [MULTER ERROR]:', error.message);
    console.error('   Código:', error.code);
    console.error('   Campo:', error.field);

    return res.status(400).json({
      success: false,
      error: `Error de subida: ${error.message}`,
      code: error.code,
      field: error.field
    });
  }

  if (error) {
    console.error('❌ [ERROR GENERAL]:', error.message);
    return res.status(500).json({
      success: false,
      error: error.message
    });
  }

  next();
});

// ----------------------------------------

// Configuración del servidor Express

// 🧱 Ruta a archivos Angular compilados
const isProduction = process.env.NODE_ENV === 'production';
const frontendPath = isProduction
  ? path.join(__dirname, '../../dist/travel-memory-app/browser')
  : null;

if (isProduction) {
  if (!fs.existsSync(frontendPath)) {
    console.error('❌ frontendPath NO existe:', frontendPath);
    process.exit(1);
  } else {
    console.log('✅ frontendPath existe:', frontendPath);
  }
  app.use(express.static(frontendPath));

  const indexPath = path.join(frontendPath, 'index.html');
  if (!fs.existsSync(indexPath)) {
    console.error('❌ index.html NO existe en:', indexPath);
    process.exit(1);
  } else {
    console.log('✅ index.html existe en:', indexPath);
  }
  // 🌀 Para cualquier ruta no API, sirve index.html SOLO en producción
  app.get('*', (req, res) => {
    res.sendFile(indexPath);
  });
}


/**
 * GET /ia/historial/:sessionId
 * Obtiene el historial de una sesión
 */
app.get('/ia/historial/:sessionId', (req, res) => {
  const { sessionId } = req.params;

  db.all(
    `SELECT * FROM conversaciones_ia 
      WHERE sessionId = ? 
      ORDER BY timestamp ASC`,
    [sessionId],
    (err, historial) => {
      if (err) {
        console.error('❌ Error obteniendo historial:', err.message);
        return res.status(500).json({ error: err.message });
      }

      // Parsear datos_estructurados si existen (con manejo de errores)
      const mensajesConDatos = historial.map(m => {
        let datosParseados = null;
        if (m.datos_estructurados) {
          try {
            datosParseados = JSON.parse(m.datos_estructurados);
          } catch (e) {
            console.warn(`⚠️  Error parseando datos_estructurados del mensaje ${m.id}:`, e.message);
          }
        }
        return {
          ...m,
          datos_estructurados: datosParseados
        };
      });

      res.json({
        sessionId,
        total: historial.length,
        mensajes: mensajesConDatos
      });
    }
  );
});

/**
 * DELETE /ia/historial/:sessionId
 * Limpia el historial de una sesión
 */
app.delete('/ia/historial/:sessionId', (req, res) => {
  const { sessionId } = req.params;

  db.run(
    'DELETE FROM conversaciones_ia WHERE sessionId = ?',
    [sessionId],
    function (err) {
      if (err) {
        console.error('❌ Error limpiando historial:', err.message);
        return res.status(500).json({ error: err.message });
      }

      console.log(`🗑️  Historial de sesión ${sessionId} eliminado (${this.changes} mensajes)`);

      res.json({
        success: true,
        deleted: this.changes
      });
    }
  );
});

/**
 * POST /ia/validar-apikey
 * Valida que una API Key funciona
 */
app.post('/ia/validar-apikey', (req, res) => {
  const { apiKey } = req.body;

  if (!apiKey) {
    return res.status(400).json({
      valida: false,
      error: 'apiKey requerida'
    });
  }

  planificadorViajesIA.validarApiKey(apiKey)
    .then(resultado => {
      res.json(resultado);
    })
    .catch(error => {
      res.status(500).json({
        valida: false,
        error: error.message
      });
    });
});

/**
 * GET /ia/sesiones-activas
 * Lista las sesiones con actividad reciente
 */
app.get('/ia/sesiones-activas', (req, res) => {
  db.all(`
      SELECT 
        sessionId,
        COUNT(*) as num_mensajes,
        MIN(timestamp) as inicio,
        MAX(timestamp) as ultimo_mensaje,
        SUM(CASE WHEN rol = 'user' THEN 1 ELSE 0 END) as mensajes_usuario,
        SUM(CASE WHEN rol = 'assistant' THEN 1 ELSE 0 END) as respuestas_ia,
        SUM(COALESCE(tokens_usados, 0)) as tokens_totales,
        MAX(CASE WHEN datos_estructurados IS NOT NULL THEN 1 ELSE 0 END) as tiene_plan
      FROM conversaciones_ia
      GROUP BY sessionId
      ORDER BY ultimo_mensaje DESC
      LIMIT 50
    `, (err, sesiones) => {
    if (err) {
      console.error('❌ Error obteniendo sesiones activas:', err.message);
      return res.status(500).json({ error: err.message });
    }

    res.json(sesiones);
  });
});

/**
 * 🛠️ ADMIN: Generar miniaturas faltantes (Legacy support)
 * Procesa vídeos que no tienen urlPoster.
 */
app.post('/api/admin/generate-missing-thumbnails', async (req, res) => {
  const r = await generarMiniaturasPendientes();
  res.json({ success: true, mensaje: `Procesados ${r.procesados} vídeos de un total de ${r.total}` });
});

console.log('🤖 Endpoints de IA configurados');


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// FIN ENDPOINTS DE IA
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// ========================================
// MAPA DE VIAJES PREVISTOS: CÁLCULO DE UBICACIÓN
// ========================================
function calcularDistancia(lat1, lon1, lat2, lon2) {
  const R = 6371; // Radio de la Tierra en km
  const dLat = (lat2 - lat1) * (Math.PI / 180);
  const dLon = (lon2 - lon1) * (Math.PI / 180);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * (Math.PI / 180)) * Math.cos(lat2 * (Math.PI / 180)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

async function geocodeDestino(destino) {
  if (!destino || typeof destino !== 'string' || !destino.trim()) {
    return null;
  }

  const resultados = await geocodificacionBackend.searchGeocode({ q: destino.trim(), limit: 1 });
  if (!Array.isArray(resultados) || resultados.length === 0) {
    return null;
  }

  const resultado = resultados[0];
  return {
    lat: Number(resultado.lat),
    lng: Number(resultado.lon),
    label: resultado.display_name || destino
  };
}

function extraerCoordenadasSeguras(valor) {
  if (!valor) return null;

  let geolocalizacion = valor;
  if (typeof valor === 'string') {
    try {
      geolocalizacion = JSON.parse(valor);
    } catch {
      return null;
    }
  }

  if (!geolocalizacion || typeof geolocalizacion !== 'object') {
    return null;
  }

  const lat = Number(
    geolocalizacion.lat ??
    geolocalizacion.latitude ??
    geolocalizacion.latitud
  );
  const lng = Number(
    geolocalizacion.lng ??
    geolocalizacion.lon ??
    geolocalizacion.longitude ??
    geolocalizacion.longitud
  );

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null;
  }

  return { lat, lng };
}

async function calcularYPersistirUbicacion(viajeId) {
  const viaje = await dbQuery.get(
    'SELECT id, destino FROM viajes WHERE id = ?',
    [viajeId]
  );

  if (!viaje) {
    return { success: false, status: 404, error: 'Viaje no encontrado' };
  }

  const archivosConGeo = await dbQuery.all(
    `SELECT a.geolocalizacion
     FROM archivos a
     JOIN actividades ac ON ac.id = a.actividadId
     WHERE ac.viajePrevistoId = ?
       AND a.geolocalizacion IS NOT NULL
       AND TRIM(a.geolocalizacion) != ''`,
    [viajeId]
  );

  const puntos = (archivosConGeo || [])
    .map(r => extraerCoordenadasSeguras(r.geolocalizacion))
    .filter(Boolean);

  let latRepresentativa = null;
  let lngRepresentativa = null;
  let metodoCalculo = null;
  let distanciaMediaKm = null;

  if (puntos.length > 0) {
    // Elegimos el punto más "central" minimizando distancia total al resto.
    let mejorPunto = puntos[0];
    let mejorCosto = Number.POSITIVE_INFINITY;

    for (const candidato of puntos) {
      const costo = puntos.reduce(
        (acum, punto) => acum + calcularDistancia(candidato.lat, candidato.lng, punto.lat, punto.lng),
        0
      );
      if (costo < mejorCosto) {
        mejorCosto = costo;
        mejorPunto = candidato;
      }
    }

    latRepresentativa = mejorPunto.lat;
    lngRepresentativa = mejorPunto.lng;
    metodoCalculo = 'archivos_gps';
    distanciaMediaKm = puntos.length > 1 ? Number((mejorCosto / (puntos.length - 1)).toFixed(3)) : 0;
  } else {
    const geocodificado = await geocodeDestino(viaje.destino);
    if (geocodificado) {
      latRepresentativa = geocodificado.lat;
      lngRepresentativa = geocodificado.lng;
      metodoCalculo = 'geocoding_destino';
    }
  }

  await dbQuery.run(
    `UPDATE viajes
     SET lat_representativa = ?, lng_representativa = ?, metodo_calculo = ?
     WHERE id = ?`,
    [latRepresentativa, lngRepresentativa, metodoCalculo, viajeId]
  );

  return {
    success: true,
    viajeId: Number(viajeId),
    lat_representativa: latRepresentativa,
    lng_representativa: lngRepresentativa,
    metodo_calculo: metodoCalculo,
    fuente_puntos: puntos.length,
    distancia_media_km: distanciaMediaKm
  };
}

// Recalcular ubicación representativa para un viaje concreto
app.post('/viajes/:id/calcular-ubicacion', async (req, res) => {
  try {
    const { id } = req.params;
    const resultado = await calcularYPersistirUbicacion(id);

    if (!resultado.success) {
      return res.status(resultado.status || 400).json(resultado);
    }

    res.json(resultado);
  } catch (error) {
    console.error('❌ Error en /viajes/:id/calcular-ubicacion:', error.message);
    res.status(500).json({
      success: false,
      error: 'Error calculando ubicación del viaje',
      detalle: error.message
    });
  }
});

// Migración masiva de ubicaciones para todos los viajes
app.post('/api/admin/migrar-viajes-ubicaciones', async (req, res) => {
  try {
    const viajes = await dbQuery.all('SELECT id FROM viajes ORDER BY id ASC', []);
    const resultados = [];

    for (const viaje of viajes) {
      try {
        const result = await calcularYPersistirUbicacion(viaje.id);
        resultados.push(result);
      } catch (errorViaje) {
        resultados.push({
          success: false,
          viajeId: viaje.id,
          error: errorViaje.message
        });
      }
    }

    const ok = resultados.filter(r => r.success).length;
    const fail = resultados.length - ok;

    res.json({
      success: true,
      total: resultados.length,
      actualizados: ok,
      errores: fail,
      resultados
    });
  } catch (error) {
    console.error('❌ Error en /api/admin/migrar-viajes-ubicaciones:', error.message);
    res.status(500).json({
      success: false,
      error: 'Error ejecutando migración de ubicaciones',
      detalle: error.message
    });
  }
});

// ========================================
// ENDPOINTS TRACK EDITS (EDICIÓN GPX NO DESTRUCTIVA)
// ========================================

// 1. Obtener edits de una actividad
app.get('/api/actividades/:id/track-edits', (req, res) => {
  const { id } = req.params;
  const sql = 'SELECT * FROM track_edits WHERE actividadId = ? ORDER BY createdAt ASC';
  db.all(sql, [id], (err, rows) => {
    if (err) {
      console.error('❌ Error obteniendo track_edits:', err.message);
      return res.status(500).json({ error: 'Error obteniendo track_edits' });
    }

    // Parse JSON fields
    const parsedRows = rows.map(row => ({
      ...row,
      startAnchor: JSON.parse(row.startAnchor_json),
      endAnchor: JSON.parse(row.endAnchor_json),
      newMode: row.config_json ? JSON.parse(row.config_json).newMode : undefined,
      estimatedSpeedKmh: row.config_json ? JSON.parse(row.config_json).estimatedSpeedKmh : undefined,
      syntheticPoints: row.syntheticPoints_json ? JSON.parse(row.syntheticPoints_json) : undefined,
      injectedGeometry: row.injectedGeometry_json ? JSON.parse(row.injectedGeometry_json) : undefined
    }));

    res.json(parsedRows);
  });
});

// 2. Crear un track edit
app.post('/api/track-edits', (req, res) => {
  const { actividadId, action, startAnchor, endAnchor, newMode, estimatedSpeedKmh, syntheticPoints, injectedGeometry } = req.body;

  if (!actividadId || !action || !startAnchor || !endAnchor) {
    return res.status(400).json({ error: 'Faltan campos obligatorios' });
  }

  const startAnchor_json = JSON.stringify(startAnchor);
  const endAnchor_json = JSON.stringify(endAnchor);
  const config_json = JSON.stringify({ newMode, estimatedSpeedKmh });
  const syntheticPoints_json = syntheticPoints ? JSON.stringify(syntheticPoints) : null;
  const injectedGeometry_json = injectedGeometry ? JSON.stringify(injectedGeometry) : null;

  const sql = `
    INSERT INTO track_edits (actividadId, action, startAnchor_json, endAnchor_json, config_json, syntheticPoints_json, injectedGeometry_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `;

  db.run(sql, [actividadId, action, startAnchor_json, endAnchor_json, config_json, syntheticPoints_json, injectedGeometry_json], function (err) {
    if (err) {
      console.error('❌ Error guardando track_edit:', err.message);
      return res.status(500).json({ error: 'Error guardando track_edit' });
    }
    res.json({ id: this.lastID, message: 'Track edit creado correctamente' });
  });
});

// 3. Eliminar un track edit
app.delete('/api/track-edits/:id', (req, res) => {
  const { id } = req.params;
  const sql = 'DELETE FROM track_edits WHERE id = ?';
  db.run(sql, [id], function (err) {
    if (err) {
      console.error('❌ Error eliminando track_edit:', err.message);
      return res.status(500).json({ error: 'Error eliminando track_edit' });
    }
    res.json({ success: true, deleted: this.changes });
  });
});

// ========================================
// ENDPOINTS SEGMENTS (Fase 2.1.a — Append al final)
// ========================================

// 1. Obtener segmentos de una actividad (ordenados por segmentOrder)
app.get('/api/actividades/:id/segments', (req, res) => {
  const { id } = req.params;
  const sql = 'SELECT * FROM segments WHERE actividadId = ? ORDER BY segmentOrder ASC';
  db.all(sql, [id], (err, rows) => {
    if (err) {
      console.error('❌ Error obteniendo segments:', err.message);
      return res.status(500).json({ error: 'Error obteniendo segments' });
    }

    const parsedRows = (rows || []).map(row => ({
      id: row.id,
      actividadId: row.actividadId,
      source: row.source,
      segmentOrder: row.segmentOrder,
      points: JSON.parse(row.points_json || '[]'),
      createdAt: row.createdAt
    }));

    // ── Enriquecimiento de modo de transporte desde el GPX original ──────────
    // Los puntos de segmentos 'original' guardados antes de esta corrección
    // no tienen el campo 'mode'. Lo leemos del GPX para que todas las rutas
    // ya guardadas se muestren con los colores correctos sin ninguna migración.
    const hasOriginalWithoutMode = parsedRows.some(
      seg => seg.source === 'original' && seg.points.length > 0 && !seg.points[0].mode
    );

    if (!hasOriginalWithoutMode) {
      // Todos los puntos ya tienen modo: respuesta directa sin leer el GPX
      return res.json(parsedRows);
    }

    // Necesitamos leer el GPX original para obtener los modos
    db.get('SELECT rutaGpxCompleto FROM actividades WHERE id = ?', [id], (gpxErr, actRow) => {
      if (gpxErr || !actRow || !actRow.rutaGpxCompleto) {
        // Si no podemos leer el GPX, devolvemos los datos sin enriquecer
        return res.json(parsedRows);
      }

      const gpxFilePath = path.join(uploadsPath, actRow.rutaGpxCompleto);

      if (!fs.existsSync(gpxFilePath)) {
        return res.json(parsedRows);
      }

      try {
        const gpxText = fs.readFileSync(gpxFilePath, 'utf8');

        // Parsear el GPX con DOMParser nativo de Node (disponible vía xmldom si está disponible,
        // o bien extraer con regex simple para máxima compatibilidad)
        // Usamos regex simple ya que el GPX es bien estructurado y evitamos dependencias
        const modeByTime = new Map(); // key: ISO time string → mode string
        const trkptRegex = /<trkpt[^>]+lat="([^"]+)"[^>]+lon="([^"]+)"[^>]*>([\s\S]*?)<\/trkpt>/g;
        const timeRegex = /<time>([^<]+)<\/time>/;
        // Etiquetas soportadas en orden de prioridad
        const modeTagsRegex = /<(?:transportMode|profileId|mode|profileName)>([^<]+)<\/(?:transportMode|profileId|mode|profileName)>/;

        let match;
        const gpxPoints = []; // [ { lat, lng, time, mode } ]

        while ((match = trkptRegex.exec(gpxText)) !== null) {
          const lat = parseFloat(match[1]);
          const lng = parseFloat(match[2]);
          const innerXml = match[3];
          const timeMatch = timeRegex.exec(innerXml);
          const modeMatch = modeTagsRegex.exec(innerXml);
          const timeStr = timeMatch ? timeMatch[1].trim() : null;
          const mode = modeMatch ? modeMatch[1].trim().toLowerCase() : null;

          if (timeStr) modeByTime.set(timeStr, mode);
          gpxPoints.push({ lat, lng, time: timeStr, mode });
        }

        console.log(`🗺️ [Segments Enrich] GPX leído: ${gpxPoints.length} puntos, ${modeByTime.size} con tiempo.`);

        // Para puntos sin tiempo, usamos búsqueda espacial por posición
        // Construimos también un índice posicional para fallback
        let gpxPosIdx = 0;

        // Enriquecer solo los segmentos 'original' cuyos puntos no tienen mode
        parsedRows.forEach(seg => {
          if (seg.source !== 'original') return;

          seg.points = seg.points.map(pt => {
            if (pt.mode) return pt; // Ya tiene modo, no tocar

            // 1. Intentar por timestamp (más preciso)
            if (pt.time) {
              const timeKey = (pt.time instanceof Date ? pt.time.toISOString() : String(pt.time)).replace(/\.000Z$/, '.000Z');
              // Intentar coincidencia exacta o con pequeñas variaciones de formato
              let mode = modeByTime.get(timeKey);
              if (!mode) {
                // Probar sin milisegundos
                const timeNoMs = timeKey.replace(/\.\d+Z$/, 'Z');
                for (const [k, v] of modeByTime) {
                  if (k.replace(/\.\d+Z$/, 'Z') === timeNoMs) { mode = v; break; }
                }
              }
              if (mode) return { ...pt, mode, hfMode: mode };
            }

            // 2. Fallback: búsqueda espacial — punto GPX más cercano
            let bestMode = null;
            let bestDist = Infinity;
            for (const gp of gpxPoints) {
              if (!gp.mode) continue;
              const d = Math.abs(gp.lat - pt.lat) + Math.abs(gp.lng - pt.lng);
              if (d < bestDist) { bestDist = d; bestMode = gp.mode; }
              if (bestDist < 0.00001) break; // Suficientemente cerca
            }

            if (bestMode && bestDist < 0.005) return { ...pt, mode: bestMode, hfMode: bestMode };
            return pt;
          });
        });

        const enrichedCount = parsedRows.reduce((acc, seg) =>
          acc + seg.points.filter(p => p.mode).length, 0);
        console.log(`✅ [Segments Enrich] ${enrichedCount} puntos enriquecidos con modo de transporte.`);

      } catch (parseErr) {
        console.error('⚠️ [Segments Enrich] Error leyendo GPX para enriquecimiento:', parseErr.message);
        // En caso de error, devolver sin enriquecer
      }

      res.json(parsedRows);
    });
  });
});


// 2. Crear un segmento (append al final)
app.post('/api/actividades/:id/segments', (req, res) => {
  const actividadId = parseInt(req.params.id, 10);
  const { source, points } = req.body;

  if (!actividadId || !points || !Array.isArray(points) || points.length === 0) {
    return res.status(400).json({ error: 'Faltan campos obligatorios (actividadId, points[])' });
  }

  const segSource = source || 'user-append';

  // Obtener el mayor segmentOrder actual para esta actividad e incrementar
  db.get('SELECT MAX(segmentOrder) as maxOrder FROM segments WHERE actividadId = ?', [actividadId], (err, row) => {
    if (err) {
      console.error('❌ Error consultando segmentOrder máximo:', err.message);
      return res.status(500).json({ error: 'Error interno' });
    }

    const nextOrder = (row && row.maxOrder !== null) ? row.maxOrder + 1 : 0;
    const points_json = JSON.stringify(points);

    const sql = `
      INSERT INTO segments (actividadId, source, segmentOrder, points_json)
      VALUES (?, ?, ?, ?)
    `;

    db.run(sql, [actividadId, segSource, nextOrder, points_json], async function (insertErr) {
      if (insertErr) {
        console.error('❌ Error guardando segment:', insertErr.message);
        return res.status(500).json({ error: 'Error guardando segment' });
      }
      console.log(`✅ Segment creado: id=${this.lastID}, actividad=${actividadId}, order=${nextOrder}, source=${segSource}, puntos=${points.length}`);

      // Recalcular estadísticas completas (terrestre, mar, aire) y sincronizar viaje
      await recalcularEstadisticasActividad(actividadId);

      res.json({ id: this.lastID, segmentOrder: nextOrder, message: 'Segment creado correctamente' });
    });
  });
});

// 3. Eliminar un segmento por ID
app.delete('/api/segments/:id', (req, res) => {
  const { id } = req.params;
  db.get('SELECT actividadId FROM segments WHERE id = ?', [id], (findErr, segRow) => {
    const actId = segRow?.actividadId;
    const sql = 'DELETE FROM segments WHERE id = ?';
    db.run(sql, [id], async function (err) {
      if (err) {
        console.error('❌ Error eliminando segment:', err.message);
        return res.status(500).json({ error: 'Error eliminando segment' });
      }
      if (actId) {
        await recalcularEstadisticasActividad(actId);
      }
      res.json({ success: true, deleted: this.changes });
    });
  });
});

// 4. Restaurar ruta original eliminando ediciones manuales
app.post('/api/actividades/:id/restaurar-ruta-original', async (req, res) => {
  const actividadId = parseInt(req.params.id, 10);
  if (!actividadId) {
    return res.status(400).json({ error: 'ID de actividad inválido' });
  }

  try {
    // 1. Obtener los puntos originales desde segments (source = 'original')
    const originalSeg = await dbQuery.get(
      'SELECT * FROM segments WHERE actividadId = ? AND source = "original" ORDER BY segmentOrder ASC LIMIT 1',
      [actividadId]
    );

    let originalPoints = [];
    if (originalSeg && originalSeg.points_json) {
      try {
        originalPoints = JSON.parse(originalSeg.points_json);
      } catch (e) {
        console.warn('⚠️ Error parseando points_json original:', e.message);
      }
    }

    // 2. Eliminar todas las modificaciones manuales de segments y track_edits
    const delSegResult = await dbQuery.run(
      'DELETE FROM segments WHERE actividadId = ? AND source != "original"',
      [actividadId]
    );
    const delEditsResult = await dbQuery.run(
      'DELETE FROM track_edits WHERE actividadId = ?',
      [actividadId]
    );

    const origMode = (originalPoints && originalPoints[0]?.mode) || 'walking';
    await dbQuery.run('UPDATE actividades SET perfilTransporte = ? WHERE id = ?', [origMode, actividadId]);

    // Recalcular estadísticas completas tras restaurar original
    await recalcularEstadisticasActividad(actividadId);

    console.log(`🧹 [RESTAURAR ORIGINAL] Actividad ${actividadId}: Eliminados ${delSegResult.changes} segmentos manuales y ${delEditsResult.changes} track_edits.`);

    res.json({
      success: true,
      message: 'Ruta original restaurada correctamente. Se eliminaron las ediciones manuales.',
      puntos: originalPoints
    });
  } catch (error) {
    console.error('❌ Error restaurando ruta original:', error.message);
    res.status(500).json({ error: 'Error restaurando ruta original', detalle: error.message });
  }
});

// 5. Guardar una ruta probable o generada como el nuevo trazado canónico de la actividad
app.post('/api/actividades/:id/guardar-ruta-generada', async (req, res) => {
  const actividadId = parseInt(req.params.id, 10);
  const { points } = req.body;

  if (!actividadId || !points || !Array.isArray(points) || points.length === 0) {
    return res.status(400).json({ error: 'Faltan campos requeridos (actividadId, points[])' });
  }

  try {
    const actRow = await dbQuery.get(
      'SELECT id, viajePrevistoId, itinerarioId, rutaGpxCompleto FROM actividades WHERE id = ?',
      [actividadId]
    );

    if (!actRow) {
      return res.status(404).json({ error: 'Actividad no encontrada' });
    }

    // 1. Limpiar todos los segments y track_edits previos
    await dbQuery.run('DELETE FROM segments WHERE actividadId = ?', [actividadId]);
    await dbQuery.run('DELETE FROM track_edits WHERE actividadId = ?', [actividadId]);

    // 1.1 Invalidad sesión visual (Alta Fidelidad) obsoleta si existía
    const vsFileRel = actRow.rutaVisualSession || `${actRow.viajePrevistoId}/${actRow.id}/metadata/visual_session.json`;
    const vsFileFull = path.join(uploadsPath, vsFileRel);
    if (fs.existsSync(vsFileFull)) {
      try { fs.unlinkSync(vsFileFull); } catch (e) {}
    }
    await dbQuery.run('UPDATE actividades SET rutaVisualSession = NULL WHERE id = ?', [actividadId]);

    // 2. Insertar los nuevos puntos como el segmento base original (segmentOrder = 0)
    const points_json = JSON.stringify(points);
    await dbQuery.run(
      `INSERT INTO segments (actividadId, source, segmentOrder, points_json) VALUES (?, 'original', 0, ?)`,
      [actividadId, points_json]
    );

    const dominantMode = points.find(p => p.mode && !['walking', 'walk', 'andando', 'caminar', 'pie', 'transport'].includes(p.mode.toLowerCase()))?.mode || points[0]?.mode || 'walking';
    await dbQuery.run('UPDATE actividades SET perfilTransporte = ? WHERE id = ?', [dominantMode, actividadId]);

    // 3. Escribir/sincronizar el archivo GPX físico en disco
    let relGpxPath = actRow.rutaGpxCompleto || `${actRow.viajePrevistoId}/${actRow.id}/gpx/recorrido.gpx`;
    const fullGpxPath = path.join(uploadsPath, relGpxPath);
    const gpxDir = path.dirname(fullGpxPath);
    if (!fs.existsSync(gpxDir)) {
      fs.mkdirSync(gpxDir, { recursive: true });
    }

    // Construir XML GPX
    let xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
    xml += '<gpx version="1.1" creator="TravelMemoryApp" xmlns="http://www.topografix.com/GPX/1/1">\n';
    xml += '  <metadata><name>Recorrido_Probable</name></metadata>\n';
    xml += '  <trk>\n    <trkseg>\n';

    for (const p of points) {
      xml += `      <trkpt lat="${p.lat}" lon="${p.lng}">\n`;
      if (p.ele !== undefined && p.ele !== null) xml += `        <ele>${p.ele}</ele>\n`;
      if (p.time) {
        const timeStr = p.time instanceof Date ? p.time.toISOString() : p.time;
        xml += `        <time>${timeStr}</time>\n`;
      }
      const mode = p.mode || p.hfMode;
      if (mode) {
        xml += `        <extensions><transportMode>${mode}</transportMode></extensions>\n`;
      }
      xml += '      </trkpt>\n';
    }

    xml += '    </trkseg>\n  </trk>\n</gpx>';
    fs.writeFileSync(fullGpxPath, xml, 'utf8');

    // 4. Actualizar rutaGpxCompleto en actividades si no existía
    if (!actRow.rutaGpxCompleto) {
      await dbQuery.run('UPDATE actividades SET rutaGpxCompleto = ? WHERE id = ?', [relGpxPath, actividadId]);
    }

    // 5. Recalcular estadísticas canónicas de actividad y viaje
    await recalcularEstadisticasActividad(actividadId);

    console.log(`✅ [GUARDAR RUTA PROBABLE] Actividad ${actividadId}: ${points.length} puntos guardados en BD y GPX sincronizado.`);

    res.json({
      success: true,
      message: 'Ruta probable guardada y sincronizada con éxito en todos los módulos.',
      totalPuntos: points.length
    });

  } catch (error) {
    console.error('❌ Error guardando ruta generada:', error.message);
    res.status(500).json({ error: 'Error guardando ruta generada', detalle: error.message });
  }
});



// ====================================================================
// 📁 MÓDULO EXPLORADOR: ENCONTRAR FOTOS Y COMPARAR CON ITINERARIO
// ====================================================================

const EXTENSIONES_IMAGEN_EXP = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.heif', '.bmp', '.tiff']);
const EXTENSIONES_VIDEO_EXP = new Set(['.mp4', '.mov', '.avi', '.mkv', '.wmv', '.flv', '.webm', '.m4v']);

// 1. Obtener todos los itinerarios con nombre completo de viaje y ordenados cronológicamente
app.get('/api/explorador/itinerarios-completos', async (req, res) => {
  try {
    const sql = `
      SELECT 
        ig.id,
        ig.viajePrevistoId,
        ig.fechaInicio,
        ig.fechaFin,
        ig.destinosPorDia,
        ig.descripcionGeneral,
        ig.tipoDeViaje,
        v.nombre AS viajeNombre,
        v.destino AS viajeDestino
      FROM ItinerarioGeneral ig
      LEFT JOIN viajes v ON ig.viajePrevistoId = v.id
      ORDER BY substr(ig.fechaInicio, 1, 10) ASC, ig.id ASC
    `;
    const itinerarios = await dbQuery.all(sql, []);

    // Formatear cada itinerario con etiqueta legible
    const resultado = (itinerarios || []).map(itin => {
      const fecha = (itin.fechaInicio || '').substring(0, 10);
      const viaje = itin.viajeNombre || itin.viajeDestino || `Viaje #${itin.viajePrevistoId}`;
      const desc = itin.descripcionGeneral || itin.destinosPorDia || `Itinerario #${itin.id}`;
      return {
        ...itin,
        etiquetaCompleta: `${fecha} - ${viaje} - ${desc}`
      };
    });

    res.json(resultado);
  } catch (error) {
    console.error('❌ Error obteniendo itinerarios completos:', error);
    res.status(500).json({ error: 'Error al obtener itinerarios', detalles: error.message });
  }
});

// 2. Vista previa de archivo local en disco
app.get('/api/explorador/preview-local', (req, res) => {
  try {
    const ruta = req.query.ruta;
    if (!ruta || typeof ruta !== 'string') {
      return res.status(400).send('Ruta no proporcionada');
    }
    const resolvedPath = path.resolve(ruta);
    if (!fs.existsSync(resolvedPath)) {
      return res.status(404).send('Archivo no encontrado en disco');
    }
    res.sendFile(resolvedPath);
  } catch (error) {
    console.error('❌ Error sirviendo preview local:', error);
    res.status(500).send('Error al cargar vista previa');
  }
});

// Helper para escanear recursivamente carpetas
function escanearCarpetaLocal(dirPath, maxDepth = 4, currentDepth = 0) {
  let archivosEncontrados = [];
  if (currentDepth > maxDepth || !fs.existsSync(dirPath)) return archivosEncontrados;

  const carpetasIgnoradas = new Set(['$recycle.bin', 'system volume information', 'node_modules', '.git']);

  try {
    const items = fs.readdirSync(dirPath, { withFileTypes: true });

    for (const item of items) {
      const nombreLower = item.name.toLowerCase();
      if (carpetasIgnoradas.has(nombreLower)) continue;

      const rutaItem = path.join(dirPath, item.name);

      if (item.isDirectory()) {
        const subArchivos = escanearCarpetaLocal(rutaItem, maxDepth, currentDepth + 1);
        archivosEncontrados = archivosEncontrados.concat(subArchivos);
      } else if (item.isFile()) {
        const ext = path.extname(item.name).toLowerCase();
        const esImg = EXTENSIONES_IMAGEN_EXP.has(ext);
        const esVid = EXTENSIONES_VIDEO_EXP.has(ext);

        if (esImg || esVid) {
          let tamano = 0;
          let fechaMod = new Date();
          try {
            const stats = fs.statSync(rutaItem);
            tamano = stats.size;
            fechaMod = stats.birthtime && stats.birthtime.getTime() > 0 ? stats.birthtime : stats.mtime;
          } catch (e) {}

          archivosEncontrados.push({
            nombre: item.name,
            rutaCompleta: rutaItem,
            tamano,
            fechaCreacion: fechaMod instanceof Date ? fechaMod.toISOString() : new Date().toISOString(),
            extension: ext.replace('.', ''),
            tipo: esImg ? 'imagen' : 'video'
          });
        }
      }
    }
  } catch (err) {
    console.warn(`⚠️ No se pudo leer carpeta: ${dirPath}`, err.message);
  }

  return archivosEncontrados;
}

// 3. Comparar archivos de la carpeta local con los de un itinerario
app.post('/api/explorador/comparar-itinerario', async (req, res) => {
  try {
    const { rutaCarpeta, itinerarioId } = req.body;

    if (!rutaCarpeta || typeof rutaCarpeta !== 'string') {
      return res.status(400).json({ error: 'Debes proporcionar una ruta de carpeta válida.' });
    }

    if (!itinerarioId) {
      return res.status(400).json({ error: 'Debes seleccionar un itinerario.' });
    }

    const resolvedCarpeta = path.resolve(rutaCarpeta.trim());
    if (!fs.existsSync(resolvedCarpeta)) {
      return res.status(404).json({ error: `La carpeta "${rutaCarpeta}" no existe o no se puede acceder a ella.` });
    }

    console.log(`🔍 [EXPLORADOR] Escaneando carpeta: ${resolvedCarpeta} para Itinerario ID: ${itinerarioId}`);

    // 1. Escanear todos los archivos en disco
    const archivosEnDisco = escanearCarpetaLocal(resolvedCarpeta);
    console.log(`📁 [EXPLORADOR] Archivos encontrados en disco: ${archivosEnDisco.length}`);

    // 2. Obtener nombres de todos los archivos existentes en el itinerario
    const sqlArchivosItinerario = `
      SELECT ar.id, ar.nombreArchivo, ar.rutaArchivo
      FROM archivos ar
      JOIN actividades ac ON ar.actividadId = ac.id
      WHERE ac.itinerarioId = ?
    `;
    const archivosItinerario = await dbQuery.all(sqlArchivosItinerario, [itinerarioId]);

    // Crear un Set con los nombres de archivos existentes (normalizados en minúsculas)
    const nombresExistentes = new Set(
      (archivosItinerario || []).map(a => (a.nombreArchivo || '').toLowerCase().trim())
    );

    // 3. Filtrar los que NO están en el itinerario
    const archivosFaltantes = archivosEnDisco.filter(archivo => {
      const nombreNorm = archivo.nombre.toLowerCase().trim();
      return !nombresExistentes.has(nombreNorm);
    });

    console.log(`✨ [EXPLORADOR] Archivos nuevos/faltantes en el itinerario: ${archivosFaltantes.length}`);

    // Obtener también las actividades del itinerario para que el cliente las use en el selector
    const actividades = await dbQuery.all(
      `SELECT ac.id, ac.nombre, ac.horaInicio, ac.horaFin, ta.nombre AS tipoActividad 
       FROM actividades ac 
       LEFT JOIN TiposActividad ta ON ac.tipoActividadId = ta.id 
       WHERE ac.itinerarioId = ? 
       ORDER BY ac.horaInicio ASC, ac.id ASC`,
      [itinerarioId]
    );

    res.json({
      totalEnDisco: archivosEnDisco.length,
      totalEnItinerario: archivosItinerario.length,
      totalFaltantes: archivosFaltantes.length,
      archivos: archivosFaltantes,
      actividades: actividades || []
    });

  } catch (error) {
    console.error('❌ Error comparando itinerario con carpeta:', error);
    res.status(500).json({ error: 'Error al comparar archivos', detalles: error.message });
  }
});

// 4. Importar archivos seleccionados y asignarlos a una actividad
app.post('/api/explorador/importar-y-asignar', async (req, res) => {
  try {
    const { archivos, actividadId } = req.body;

    if (!archivos || !Array.isArray(archivos) || archivos.length === 0) {
      return res.status(400).json({ error: 'No se enviaron archivos para importar.' });
    }

    if (!actividadId) {
      return res.status(400).json({ error: 'Debes seleccionar una actividad destino.' });
    }

    // Verificar que la actividad existe
    const actividad = await dbQuery.get('SELECT * FROM actividades WHERE id = ?', [actividadId]);
    if (!actividad) {
      return res.status(404).json({ error: 'Actividad no encontrada.' });
    }

    let importados = 0;
    let errores = [];

    for (const archivo of archivos) {
      try {
        if (!fs.existsSync(archivo.rutaCompleta)) {
          errores.push(`No existe: ${archivo.nombre}`);
          continue;
        }

        // Generar nombre de destino único en carpeta uploads
        const ext = path.extname(archivo.nombre);
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const nombreArchivoDestino = `${uniqueSuffix}${ext}`;
        const rutaDestinoAbsoluta = path.join(uploadsPath, nombreArchivoDestino);

        // Copiar archivo a uploads
        fs.copyFileSync(archivo.rutaCompleta, rutaDestinoAbsoluta);

        // Mime-type
        const extClean = (archivo.extension || ext.replace('.', '')).toLowerCase();
        let mimeType = 'application/octet-stream';
        if (['jpg', 'jpeg'].includes(extClean)) mimeType = 'image/jpeg';
        else if (extClean === 'png') mimeType = 'image/png';
        else if (extClean === 'webp') mimeType = 'image/webp';
        else if (extClean === 'gif') mimeType = 'image/gif';
        else if (extClean === 'mp4') mimeType = 'video/mp4';
        else if (extClean === 'mov') mimeType = 'video/quicktime';
        else if (extClean === 'webm') mimeType = 'video/webm';

        const tipo = EXTENSIONES_IMAGEN_EXP.has('.' + extClean) ? 'imagen' : 'video';
        const fechaCreacion = archivo.fechaCreacion || new Date().toISOString();
        const horaCaptura = new Date(fechaCreacion).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

        const sqlInsert = `
          INSERT INTO archivos (
            nombreArchivo,
            rutaArchivo,
            tipo,
            fechaCreacion,
            fechaActualizacion,
            horaCaptura,
            actividadId,
            descripcion,
            metadatos,
            version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `;

        const metadatos = JSON.stringify({
          rutaOriginal: archivo.rutaCompleta,
          origen: 'encontrar-fotos-explorador',
          fechaImportacion: new Date().toISOString(),
          tamano: archivo.tamano || 0,
          tipoMime: mimeType
        });

        await dbQuery.run(sqlInsert, [
          archivo.nombre,
          `uploads/${nombreArchivoDestino}`,
          tipo,
          fechaCreacion,
          fechaCreacion,
          horaCaptura,
          actividadId,
          `Importado desde ${path.dirname(archivo.rutaCompleta)}`,
          metadatos
        ]);

        importados++;
      } catch (err) {
        console.error(`❌ Error importando archivo ${archivo.nombre}:`, err);
        errores.push(`${archivo.nombre}: ${err.message}`);
      }
    }

    console.log(`✅ [EXPLORADOR] Importación finalizada: ${importados} importados a Actividad #${actividadId}`);

    res.json({
      exito: true,
      importados,
      totalSolicitados: archivos.length,
      errores
    });

  } catch (error) {
    console.error('❌ Error en importar-y-asignar:', error);
    res.status(500).json({ error: 'Error durante la importación', detalles: error.message });
  }
});

// ========================================
// 🛡️ MANEJADOR GLOBAL DE ERRORES (CORS SAFE)
// ========================================
app.use((err, req, res, next) => {
  console.error('\n💥 [ERROR GLOBAL] Detectado error no manejado:', err.message);
  console.error(err.stack);

  // Asegurar que las cabeceras CORS se mantengan incluso en crash 500
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
  }

  res.status(500).json({
    error: 'Error interno del servidor',
    detalles: err.message,
    stack: process.env.NODE_ENV === 'development' ? err.stack : undefined
  });
});

// Configurar el puerto y poner a escuchar el servidor
const PORT = process.env.PORT || 3000;
const HTTPS_PORT = process.env.HTTPS_PORT || 3001;

// Helper para configurar Timeouts Extensos en servidores HTTP
const configureServerTimeouts = (server) => {
  server.requestTimeout = 30 * 60 * 1000; // 30 Minutos de parseo
  server.headersTimeout = 30 * 60 * 1000; // 30 Minutos por si los headers vienen fragmentados
  server.keepAliveTimeout = 2 * 60 * 1000; // 2 minutos free
  server.timeout = 30 * 60 * 1000; // Socket general (30 min)
  console.log('⏱️ Timeouts de red ajustados para permitir subidas gigantes (>1GB)');
};

// Servidor HTTP (para compatibilidad)
// Un momento después de arrancar se completan las miniaturas de vídeo que falten
setTimeout(() => generarMiniaturasPendientes(), 5000);

const httpServer = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor backend HTTP escuchando en http://0.0.0.0:${PORT}`);
});
configureServerTimeouts(httpServer);

// Servidor HTTPS
const https = require('https');

// Usar certificado .pfx generado con PowerShell
let httpsServerInstance;
try {
  const sslOptions = {
    pfx: fs.readFileSync(path.join(__dirname, '../../ssl/server.pfx')),
    passphrase: 'password'
  };

  httpsServerInstance = https.createServer(sslOptions, app);
  httpsServerInstance.listen(HTTPS_PORT, '0.0.0.0', () => {
    console.log(`Servidor backend HTTPS escuchando en https://0.0.0.0:${HTTPS_PORT}`);
  });
  configureServerTimeouts(httpsServerInstance);
} catch (error) {
  console.log('⚠️  Certificados SSL no encontrados, solo HTTP disponible');
}
