/**
 * ==============================================================================
 * ESTADÍSTICAS DE ACTIVIDAD (desde STATS_DESDE). Módulo nuevo, sin dependencias
 * de server.js: no modifica ningún cálculo existente.
 *
 * Reglas de consistencia (ver análisis de datos 01/12/2026):
 *  - Solo actividades con fecha de itinerario >= STATS_DESDE.
 *  - El medio sale del desglose de la descripción si existe ("Caminar", "Coche"…);
 *    si no, de perfilTransporte; si sigue siendo desconocido, de la velocidad media.
 *  - Los pasos solo cuentan a pie: reloj (travel_health_activity) > pasos de
 *    AudioPhoto (pasosEstimados, ya solo a pie) > km a pie × 1,28.
 *  - Km y tiempo por medio salen de los tramos. Si distanciaKm difiere del desglose
 *    más de un 20 %, manda el desglose y se avisa.
 *  - Actividades sin km ni tiempo no cuentan (son paradas, no desplazamientos).
 *  - Distancia sin tiempo (velocidad imposible) se excluye y se avisa.
 *  - Posibles duplicados (mismos pasos y km en el mismo día) se avisan y no se suman dos veces.
 * ==============================================================================
 */

const STATS_DESDE = '2026-09-01';
const PASOS_POR_M = 1.28; // misma estimación que AudioPhoto

const MODO = {
  walking: 'walking',
  running: 'running',
  cycling: 'cycling',
  driving: 'driving',
  bus: 'bus',
  train: 'train',
  boat: 'boat',
  plane: 'plane',
  other: 'other',
  unknown: 'unknown',
};

/** Nombre libre del desglose ("Caminar", "A pie", "Coche", "Bus"…) → modo. */
function modoDeNombre(nombre) {
  const t = String(nombre || '').toLowerCase();
  if (/corr|running/.test(t)) return MODO.running;
  if (/caminar|a pie|andar|walk|senderism/.test(t)) return MODO.walking;
  if (/bici|bike|cycl/.test(t)) return MODO.cycling;
  if (/coche|taxi|conduc|driv|\bcar\b|auto(?!b)/.test(t)) return MODO.driving;
  if (/bus|autob/.test(t)) return MODO.bus;
  if (/tren|train|metro|tranv/.test(t)) return MODO.train;
  if (/barco|ferry|boat|crucero|travesia|travesía/.test(t)) return MODO.boat;
  if (/avi[oó]n|plane|flight/.test(t)) return MODO.plane;
  if (/vehiculo|vehículo|moto|patinete/.test(t)) return MODO.other;
  return null;
}

/** perfilTransporte de la base → modo. */
function modoDePerfil(perfil) {
  return modoDeNombre(perfil) || null;
}

/** "01:23:45", "3h 06m", "43m", "3:06:50" → segundos. */
function aSegundos(txt) {
  if (!txt) return 0;
  const t = String(txt).trim();
  let m = t.match(/^(\d+):(\d{2}):(\d{2})$/);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  m = t.match(/(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?/);
  if (m && (m[1] || m[2])) return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60;
  return 0;
}

/** Desglose "- Caminar: 1.47 km (00:21:00)" de la descripción → tramos por medio. */
function desgloseDeDescripcion(descripcion) {
  if (!descripcion || !/Desglose transporte/i.test(descripcion)) return null;
  const tramos = [];
  for (const linea of String(descripcion).split(/\r?\n/)) {
    const m = linea.match(/-\s*([^:]+):\s*([\d.,]+)\s*km(?:\s*\(([^)]*)\))?/i);
    if (!m) continue;
    const modo = modoDeNombre(m[1]);
    if (!modo) continue;
    tramos.push({
      modo,
      km: Number(m[2].replace(',', '.')) || 0,
      seg: aSegundos(m[3]),
    });
  }
  return tramos.length ? tramos : null;
}

/** Medio inferido de la velocidad media (solo si no hay otra fuente). */
function modoPorVelocidad(kmh) {
  if (kmh <= 0) return MODO.unknown;
  if (kmh < 8) return MODO.walking;
  if (kmh < 25) return MODO.cycling;
  return MODO.other;
}

/** Tramos de una actividad, con su fuente. */
function tramosDeActividad(a) {
  const desglose = desgloseDeDescripcion(a.descripcion);
  const kmTotal = Number(a.distanciaKm) || 0;
  const segTotal = aSegundos(a.duracionFormateada) || Number(a.duracionSegundos) || 0;
  if (desglose) {
    const sumaKm = desglose.reduce((s, t) => s + t.km, 0);
    const discrepa = kmTotal > 0 && sumaKm > 0 && Math.abs(kmTotal - sumaKm) / Math.max(kmTotal, sumaKm) > 0.2;
    // Sin duración por tramo en el desglose: se reparte la duración total según los km.
    const segDesglose = desglose.reduce((s, t) => s + t.seg, 0);
    if (segDesglose <= 0 && segTotal > 0) {
      for (const t of desglose) {
        t.seg = sumaKm > 0 ? Math.round(segTotal * (t.km / sumaKm)) : Math.round(segTotal / desglose.length);
      }
    }
    return { tramos: desglose, fuente: 'desglose', discrepa, kmTotal, segTotal };
  }
  let modo = modoDePerfil(a.perfilTransporte);
  let fuente = 'perfil';
  if (!modo || modo === MODO.unknown) {
    const kmh = segTotal > 0 ? kmTotal / (segTotal / 3600) : 0;
    modo = modoPorVelocidad(kmh);
    fuente = 'velocidad';
  }
  return {
    tramos: [{ modo, km: kmTotal, seg: segTotal }],
    fuente,
    discrepa: false,
    kmTotal,
    segTotal,
  };
}

/**
 * Calcula las estadísticas de una lista de actividades.
 * @param {Array} actividades filas de actividades + fecha (`fecha`, YYYY-MM-DD) +
 *   `pasosReloj` (suma de travel_health_activity.steps o null).
 * @returns {{ actividades: Array, avisos: Array }}
 */
function calcularActividades(actividades) {
  const avisos = [];
  const visto = new Map(); // duplicados: mismo día + pasos + km
  const salida = [];

  for (const a of actividades) {
    if (!a.fecha || a.fecha < STATS_DESDE) continue;
    const { tramos, fuente, discrepa, kmTotal, segTotal } = tramosDeActividad(a);
    const kmSuma = tramos.reduce((s, t) => s + t.km, 0);
    const segSuma = tramos.reduce((s, t) => s + t.seg, 0);
    if (kmSuma <= 0 && segSuma <= 0) {
      avisos.push({ tipo: 'sin_desplazamiento', actividadId: a.id, fecha: a.fecha });
      continue;
    }
    // Con distancia pero sin tiempo, la velocidad no tiene sentido: se excluye y se avisa.
    if (kmSuma > 0 && segSuma <= 0) {
      avisos.push({ tipo: 'sin_tiempo', actividadId: a.id, fecha: a.fecha, km: kmSuma });
      continue;
    }
    if (discrepa) {
      avisos.push({ tipo: 'distancia_corregida', actividadId: a.id, fecha: a.fecha, de: kmTotal, a: kmSuma });
    }

    const kmAPie = tramos.filter(t => t.modo === MODO.walking || t.modo === MODO.running)
      .reduce((s, t) => s + t.km, 0);
    const kmTotalActividad = discrepa ? kmSuma : (kmTotal || kmSuma);

    // Pasos: solo a pie. Reloj > estimación de la app (si casi todo es a pie) > km/0,75.
    let pasos = 0;
    let pasosFuente = 'ninguna';
    if (a.pasosReloj && a.pasosReloj > 0) {
      pasos = a.pasosReloj;
      pasosFuente = 'reloj';
    } else if (Number(a.pasosEstimados) > 0) {
      // AudioPhoto ya guarda solo los pasos a pie: se usan tal cual.
      pasos = Number(a.pasosEstimados);
      pasosFuente = 'app';
    } else if (kmAPie > 0) {
      pasos = Math.round(kmAPie * 1000 * PASOS_POR_M);
      pasosFuente = 'estimado';
    }

    // Duplicado probable: mismos pasos y km en el mismo día.
    const clave = `${a.fecha}|${pasos}|${kmAPie.toFixed(2)}`;
    const duplicadoDe = visto.get(clave);
    if (duplicadoDe !== undefined && pasos > 0) {
      avisos.push({ tipo: 'posible_duplicado', actividadId: a.id, duplicadoDe, fecha: a.fecha });
      continue;
    }
    visto.set(clave, a.id);

    salida.push({
      id: a.id,
      viajeId: a.viajeId,
      fecha: a.fecha,
      nombre: a.nombre,
      horaInicio: a.horaInicio || null,
      horaFin: a.horaFin || null,
      fuente,
      pasos,
      pasosFuente,
      kmAPie,
      kmTotal: kmTotalActividad,
      segTotal: segSuma || segTotal,
      tramos: tramos.map(t => ({ modo: t.modo, km: t.km, seg: t.seg })),
    });
  }
  return { actividades: salida, avisos };
}

/** Agrega actividades calculadas en totales y serie. */
function agregar(actividades) {
  const porModo = {};
  let pasos = 0, kmAPie = 0, segAPie = 0, segTransporte = 0, kmTotal = 0;
  const dias = new Set();
  for (const a of actividades) {
    dias.add(a.fecha);
    pasos += a.pasos;
    for (const t of a.tramos) {
      porModo[t.modo] = porModo[t.modo] || { km: 0, seg: 0 };
      porModo[t.modo].km += t.km;
      porModo[t.modo].seg += t.seg;
      kmTotal += t.km;
      if (t.modo === MODO.walking || t.modo === MODO.running) {
        kmAPie += t.km;
        segAPie += t.seg;
      } else {
        segTransporte += t.seg;
      }
    }
  }
  for (const k of Object.keys(porModo)) {
    porModo[k].km = Number(porModo[k].km.toFixed(2));
  }
  return {
    rutas: actividades.length,
    diasActivos: dias.size,
    pasos,
    kmAPie: Number(kmAPie.toFixed(2)),
    kmTotal: Number(kmTotal.toFixed(2)),
    segAPie,
    segTransporte,
    porModo,
  };
}

module.exports = {
  STATS_DESDE,
  MODO,
  modoDeNombre,
  aSegundos,
  desgloseDeDescripcion,
  tramosDeActividad,
  calcularActividades,
  agregar,
};
