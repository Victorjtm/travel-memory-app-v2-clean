/**
 * Adapta los datos de AudioPhoto al formato que Travel ya sabe leer.
 * Solo funciones puras: no toca el importador ni los cálculos comunes de Travel.
 */

const num = (v) => {
  if (v === undefined || v === null || v === '') return 0;
  const n = typeof v === 'string' ? parseFloat(v.replace(',', '.')) : Number(v);
  return Number.isFinite(n) ? n : 0;
};

const primero = (...valores) => valores.find(v => v !== undefined && v !== null && v !== '');

const aSegundos = (hms) => {
  const p = String(hms || '').trim().split(':').map(Number);
  if (p.length < 2 || p.length > 3 || p.some(n => !Number.isFinite(n))) return 0;
  return p.reduce((acc, n) => acc * 60 + n, 0);
};

const aHms = (segundos) => {
  const s = Math.max(0, Math.round(segundos || 0));
  const dos = (n) => String(n).padStart(2, '0');
  return `${dos(Math.floor(s / 3600))}:${dos(Math.floor((s % 3600) / 60))}:${dos(s % 60)}`;
};

// "18'43\"" o "00:18:43" → "00:18:43"
const ritmoAHms = (v) => {
  const m = String(v || '').match(/^(\d+)'(\d+)/);
  if (m) return aHms(Number(m[1]) * 60 + Number(m[2]));
  const s = aSegundos(v);
  return s > 0 ? aHms(s) : null;
};

const NOMBRES_MODO = {
  walking: 'A pie', running: 'Corriendo', driving: 'Coche', cycling: 'Bicicleta',
  boat: 'Barco', bus: 'Autobús', train: 'Tren', plane: 'Avión'
};

function modoDe(item) {
  const texto = [item && item.tipo, item && item.profileId, item && item.id, item && item.nombre]
    .filter(v => typeof v === 'string').join(' ').toLowerCase();
  if (/driv|coche|\bcar\b|auto(?!b)/.test(texto)) return 'driving';
  if (/bus/.test(texto)) return 'bus';
  if (/train|tren/.test(texto)) return 'train';
  if (/boat|barco|ship|ferry|cruc/.test(texto)) return 'boat';
  if (/plane|avi[oó]n|flight/.test(texto)) return 'plane';
  if (/bici|bike|cycl/.test(texto)) return 'cycling';
  if (/run|corr/.test(texto)) return 'running';
  return 'walking';
}

/** Une varios salud.json del reloj (envío "con reloj" sin salud propia). */
function unirSalud(lista) {
  const validas = lista.filter(s => s && s.totales);
  if (validas.length <= 1) return validas[0] || null;
  const suma = (k) => validas.reduce((a, s) => a + num(s.totales[k]), 0);
  const fcMax = Math.max(...validas.map(s => num(s.totales.fcMax)));
  return {
    ...validas[0],
    totales: {
      ...validas[0].totales,
      distanciaKm: Number(suma('distanciaKm').toFixed(2)),
      distanciaMetros: Math.round(suma('distanciaMetros')),
      pasos: suma('pasos'),
      caloriasActivas: suma('caloriasActivas'),
      fcMax: fcMax || null,
      fcMedia: null
    },
    caloriasTotales: validas.reduce((a, s) => a + num(s.caloriasTotales), 0),
    duracionFormateada: aHms(validas.reduce((a, s) => a + aSegundos(s.duracionFormateada), 0)),
    intervalos: validas.flatMap(s => s.intervalos || [])
  };
}

/**
 * Fuente única de cifras, con la misma prioridad que la app: reloj (salud.json) y,
 * si no hay, estadisticas.json y manifest.
 */
function cifras(manifest, est, salud) {
  const m = (manifest && manifest.estadisticas) || {};
  const e = { ...m, ...(est || {}) };
  const t = (salud && salud.totales) || {};

  const km = num(t.distanciaKm) || num(primero(e.km, e.distanciaKm, e.distancia_km));
  const metros = num(t.distanciaMetros) || num(primero(e.distanciaMetros, e.distancia_metros)) || Math.round(km * 1000);
  const pasos = Math.round(num(t.pasos) || num(primero(e.pasos, e.pasos_estimados)));
  const calorias = Math.round(num(t.caloriasActivas) || num(primero(e.calorias, e.calorias_kcal)));

  const unificada = /unificad/i.test(String(e.source || (manifest && manifest.source) || ''));
  const segundos =
    aSegundos(salud && salud.duracionFormateada) ||
    (unificada ? aSegundos(e.tiempoMarchaFormateado) : 0) ||
    aSegundos(primero(e.tiempoEmpleado, e.tiempoFormateado, e.duracion_ui)) ||
    num(primero(e.duracionTotalSegundos, e.tiempoSegundos));

  return {
    km: Number(km.toFixed(2)),
    metros: Math.round(metros),
    pasos,
    calorias,
    segundos: Math.round(segundos),
    duracion: aHms(segundos),
    // Sin reloj se respeta la velocidad de la app; con reloj se calcula con sus cifras
    velMedia: !t.distanciaKm && num(primero(e.velocidadMediaKmh, e.velocidadMedia)) ? num(primero(e.velocidadMediaKmh, e.velocidadMedia)) : segundos > 0 && km > 0 ? Number((km / (segundos / 3600)).toFixed(2)) : num(primero(e.velocidadMediaKmh, e.velocidadMedia)),
    velMax: num(primero(e.velocidadMaximaKmh, e.velocidadMaxima)),
    velMin: num(primero(e.velocidadMinimaKmh, e.velocidadMinima))
  };
}

/** Desglose por transporte con los campos que Travel entiende. */
function desglose(manifest, est, c) {
  const origen = [est && est.desgloseTransporte, manifest && manifest.desgloseTransporte,
    manifest && manifest.estadisticas && manifest.estadisticas.desgloseTransporte]
    .find(d => Array.isArray(d) && d.length) || [];

  return origen.map(item => {
    const modo = modoDe(item);
    const unico = origen.length === 1;
    const metros = unico ? c.metros : Math.round(num(item.distanciaMetros || item.distance) || num(item.distanciaKm || item.km) * 1000);
    const segundos = unico ? c.segundos : Math.round(num(item.duracionSegundos || item.duration));
    return {
      ...item,
      tipo: modo,
      nombre: NOMBRES_MODO[modo],
      distanciaMetros: metros,
      distanciaKm: Number((metros / 1000).toFixed(2)),
      km: Number((metros / 1000).toFixed(2)),
      duracionSegundos: segundos,
      duracionFormateada: aHms(segundos),
      pasos: modo === 'walking' || modo === 'running' ? (unico ? c.pasos : Math.round(num(item.pasos)) || (origen.filter(o => modoDe(o) === modo).length === 1 ? c.pasos : 0)) : 0
    };
  });
}

/** Devuelve copias de manifest y estadísticas listas para el importador y las pantallas de Travel. */
function adaptar(manifest, est, salud) {
  const c = cifras(manifest, est, salud);
  const lista = desglose(manifest, est, c);
  const principal = lista.slice().sort((a, b) => b.distanciaMetros - a.distanciaMetros)[0];
  const multimedia = Array.isArray(manifest.multimedia) ? manifest.multimedia : [];
  const contar = (tipo) => multimedia.filter(x => String(x.tipo || '').toLowerCase() === tipo).length;
  const base = { ...(manifest.estadisticas || {}), ...(est || {}) };

  const comunes = {
    km: c.km, distanciaKm: c.km, distancia_km: c.km,
    distanciaMetros: c.metros, distancia_metros: c.metros,
    pasos: c.pasos, pasos_estimados: c.pasos,
    calorias: c.calorias,
    tiempoEmpleado: c.duracion, duracion_formateada: c.duracion,
    duracionSegundos: c.segundos, duracion_segundos: c.segundos,
    velocidadMedia: c.velMedia, velocidadMediaKmh: c.velMedia,
    velocidadMaxima: c.velMax, velocidadMinima: c.velMin,
    desgloseTransporte: lista,
    desglose_transporte: lista,
    perfilTransporte: principal ? principal.tipo : 'walking',
    tiempoMarcha: primero(base.tiempoMarchaFormateado, base.tiempoMarcha) || null,
    tiempoParada: primero(base.tiempoParadaFormateado, base.tiempoParada) || null,
    tiempoPausa: primero(base.tiempoPausaFormateado, base.tiempoPausa) || null,
    altitudMaxima: primero(base.maxAltitude, base.altitudMaxima) ?? null,
    altitudMinima: primero(base.minAltitude, base.altitudMinima) ?? null,
    cadencia: num(primero(salud && salud.cadenciaMedia, base.cadenciaMedia, base.cadencia)),
    zancada: num(primero(salud && salud.zancadaMedia, base.zancadaMedia, base.zancada)),
    ritmoMedio: (salud && salud.ritmoMedio) || base.ritmoMedio || null,
    fotos: contar('foto'), videos: contar('video'), audios: contar('audio'),
    num_fotos: contar('foto'), num_videos: contar('video'), num_audios: contar('audio')
  };

  return {
    manifest: {
      ...manifest,
      multimedia,
      desgloseTransporte: lista,
      estadisticas: { ...(manifest.estadisticas || {}), ...comunes }
    },
    estadisticas: { ...(est || {}), ...comunes },
    cifras: c,
    desglose: lista,
    perfil: comunes.perfilTransporte
  };
}

/** Quita lo que confunde al importador: fecha de exportación (<metadata>) y los <wpt>. */
function limpiarGpx(texto) {
  return String(texto)
    .replace(/<metadata\b[\s\S]*?<\/metadata>/g, '')
    .replace(/<wpt\b[^>]*\/>/g, '')
    .replace(/<wpt\b[\s\S]*?<\/wpt>/g, '');
}

const dos = (n) => String(n).padStart(2, '0');
const diaLocal = (d) => `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
const horaLocal = (d) => `${dos(d.getHours())}:${dos(d.getMinutes())}`;

/** Fechas reales a partir de los puntos del track (hora local del PC). */
function fechasDelTrack(gpx, rutaId) {
  const tiempos = [];
  for (const m of String(gpx || '').matchAll(/<trkpt\b[\s\S]*?<\/trkpt>/g)) {
    const t = m[0].match(/<time>([^<]+)<\/time>/);
    const d = t && new Date(t[1]);
    if (d && !isNaN(d)) tiempos.push(d);
  }
  const puntos = (String(gpx || '').match(/<trkpt\b/g) || []).length;
  const carpeta = String(rutaId || '').match(/(?:^|_)(20\d{2})(\d{2})(\d{2})(?=_|$)/);
  const deCarpeta = carpeta ? `${carpeta[1]}-${carpeta[2]}-${carpeta[3]}` : null;

  if (!tiempos.length) {
    return deCarpeta ? { inicio: deCarpeta, fin: deCarpeta, horaInicio: null, horaFin: null, dias: 1, diasConDatos: 1, puntos } : null;
  }
  tiempos.sort((a, b) => a - b);
  const a = tiempos[0];
  const b = tiempos[tiempos.length - 1];
  const inicio = diaLocal(a);
  const fin = diaLocal(b);
  return {
    inicio, fin,
    horaInicio: horaLocal(a),
    horaFin: horaLocal(b),
    dias: Math.round((new Date(`${fin}T12:00:00Z`) - new Date(`${inicio}T12:00:00Z`)) / 86400000) + 1,
    diasConDatos: new Set(tiempos.map(diaLocal)).size,
    puntos
  };
}

module.exports = { adaptar, limpiarGpx, fechasDelTrack, unirSalud, modoDe, ritmoAHms, aSegundos, aHms, num };
