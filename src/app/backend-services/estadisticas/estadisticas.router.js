/**
 * ==============================================================================
 * ESTADÍSTICAS: GET /api/estadisticas/resumen?granularidad=dia|semana|mes|anio&fecha=YYYY-MM-DD
 * Solo lectura. Usa estadisticas.calculo.js y solo cuenta desde STATS_DESDE.
 * ==============================================================================
 */

const express = require('express');
const path = require('path');
const sqlite3 = require('sqlite3');
const C = require('./estadisticas.calculo');

const router = express.Router();
const DB_PATH = path.resolve(__dirname, '..', '..', '..', '..', 'viajes.db');

function abrirDb() {
  const db = new sqlite3.Database(DB_PATH, sqlite3.OPEN_READONLY);
  return new Promise(resolve => resolve({
    all: (sql, p = []) => new Promise((ok, ko) => db.all(sql, p, (e, r) => (e ? ko(e) : ok(r)))),
    close: () => new Promise(ok => db.close(() => ok())),
  }));
}

/** Filas de actividades con su fecha de itinerario y sus pasos del reloj. */
async function cargarActividades(db) {
  return db.all(`
    SELECT a.id, a.viajePrevistoId AS viajeId, a.nombre, a.descripcion, a.perfilTransporte,
           a.distanciaKm, a.duracionFormateada, a.duracionSegundos, a.pasosEstimados,
           a.horaInicio, a.horaFin, substr(i.fechaInicio, 1, 10) AS fecha,
           (SELECT SUM(h.steps) FROM travel_health_activity h WHERE h.activity_id = a.id) AS pasosReloj
    FROM actividades a
    LEFT JOIN ItinerarioGeneral i ON i.id = a.itinerarioId
    WHERE substr(i.fechaInicio, 1, 10) >= ?`, [C.STATS_DESDE]);
}

const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const aDate = s => new Date(`${s}T12:00:00Z`);
const sumaDias = (s, n) => { const d = aDate(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };

/** Periodo alrededor de una fecha ancla. Semana: lunes a domingo. */
function periodo(granularidad, ancla) {
  if (granularidad === 'dia') return { desde: ancla, hasta: ancla, etiqueta: ancla };
  if (granularidad === 'semana') {
    const d = aDate(ancla);
    const diaSemana = (d.getUTCDay() + 6) % 7; // 0 = lunes
    const desde = sumaDias(ancla, -diaSemana);
    return { desde, hasta: sumaDias(desde, 6), etiqueta: `Semana del ${desde}` };
  }
  if (granularidad === 'anio') {
    const y = ancla.slice(0, 4);
    return { desde: `${y}-01-01`, hasta: `${y}-12-31`, etiqueta: y };
  }
  const y = ancla.slice(0, 4), m = ancla.slice(5, 7);
  const ultimo = new Date(Date.UTC(Number(y), Number(m), 0)).getUTCDate();
  return { desde: `${y}-${m}-01`, hasta: `${y}-${m}-${pad(ultimo)}`, etiqueta: `${y}-${m}` };
}

/** Serie de la vista: un punto por día (semana, mes), por mes (año) o por ruta (día). */
function serie(granularidad, actividades, p) {
  if (granularidad === 'dia') {
    return actividades.map(a => ({
      id: a.id, etiqueta: a.nombre, horaInicio: a.horaInicio, horaFin: a.horaFin,
      pasos: a.pasos, kmAPie: a.kmAPie, segTotal: a.segTotal, tramos: a.tramos,
    }));
  }
  const puntos = [];
  if (granularidad === 'anio') {
    for (let m = 1; m <= 12; m++) {
      const mes = `${p.desde.slice(0, 4)}-${pad(m)}`;
      const del = actividades.filter(a => a.fecha.startsWith(mes));
      const t = C.agregar(del);
      puntos.push({ desde: `${mes}-01`, etiqueta: mes, pasos: t.pasos, kmAPie: t.kmAPie, segTotal: t.segAPie + t.segTransporte });
    }
    return puntos;
  }
  let d = p.desde;
  while (d <= p.hasta) {
    const del = actividades.filter(a => a.fecha === d);
    const t = C.agregar(del);
    puntos.push({ desde: d, etiqueta: d, pasos: t.pasos, kmAPie: t.kmAPie, segTotal: t.segAPie + t.segTransporte });
    d = sumaDias(d, 1);
  }
  return puntos;
}

/** "9:05", "09:05:33" → "09:05" (para comparar y mostrar). */
const hhmm = h => {
  const m = String(h || '').match(/(\d{1,2}):(\d{2})/);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};

/** Tabla diaria: solo días con rutas, con horario (primera salida – última llegada). */
function dias(actividades) {
  const porDia = new Map();
  for (const a of actividades) {
    if (!porDia.has(a.fecha)) porDia.set(a.fecha, []);
    porDia.get(a.fecha).push(a);
  }
  return [...porDia.keys()].sort().map(fecha => {
    const del = porDia.get(fecha);
    const t = C.agregar(del);
    const inicios = del.map(a => hhmm(a.horaInicio)).filter(Boolean).sort();
    const fines = del.map(a => hhmm(a.horaFin)).filter(Boolean).sort();
    return {
      fecha, rutas: t.rutas, pasos: t.pasos, kmAPie: t.kmAPie, kmTotal: t.kmTotal,
      segTotal: t.segAPie + t.segTransporte,
      horaInicio: inicios[0] || null, horaFin: fines[fines.length - 1] || null,
    };
  });
}

router.get('/resumen', async (req, res) => {
  const granularidad = ['dia', 'semana', 'mes', 'anio'].includes(req.query.granularidad) ? req.query.granularidad : 'mes';
  let db;
  try {
    db = await abrirDb();
    const filas = await cargarActividades(db);
    const { actividades, avisos } = C.calcularActividades(filas);
    const ultimoConDatos = actividades.reduce((m, a) => (a.fecha > m ? a.fecha : m), C.STATS_DESDE);
    const fechaValida = /^\d{4}-\d{2}-\d{2}$/.test(req.query.fecha || '') ? req.query.fecha : null;
    const ancla = fechaValida || ultimoConDatos;
    const p = periodo(granularidad, ancla);
    const delPeriodo = actividades.filter(a => a.fecha >= p.desde && a.fecha <= p.hasta);
    const totales = C.agregar(delPeriodo);
    res.json({
      granularidad,
      periodo: p,
      desdeFecha: C.STATS_DESDE,
      ultimoConDatos,
      totales,
      serie: serie(granularidad, delPeriodo, p),
      dias: dias(delPeriodo),
      rutasDetalle: delPeriodo.map(a => ({
        id: a.id, fecha: a.fecha, nombre: a.nombre,
        horaInicio: hhmm(a.horaInicio), horaFin: hhmm(a.horaFin),
        pasos: a.pasos, kmAPie: a.kmAPie, kmTotal: a.kmTotal, segTotal: a.segTotal,
      })),
      avisos: avisos.filter(x => x.fecha >= p.desde && x.fecha <= p.hasta),
      nota: 'Pasos a pie. El tiempo a pie y en transporte viene de los tramos. Rutas anteriores a 01-09-2026 no se incluyen.',
    });
  } catch (err) {
    res.status(500).json({ error: 'No se pudieron calcular las estadísticas', detalle: err.message });
  } finally {
    if (db) await db.close();
  }
});

module.exports = router;
