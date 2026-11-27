const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

let ffmpegStatic = null;
try {
  ffmpegStatic = require(path.join(process.cwd(), 'node_modules/ffmpeg-static'));
} catch (e) {
  try { ffmpegStatic = require('ffmpeg-static'); } catch (e2) {}
}

let sharp = null;
try {
  sharp = require(path.join(process.cwd(), 'node_modules/sharp'));
} catch (e) {
  try { sharp = require('sharp'); } catch (e2) {}
}

const FFMPEG_BIN = ffmpegStatic || 'ffmpeg';

const UPLOADS_DIR = path.resolve(__dirname, '../../../uploads');
const ASSETS_DIR = path.resolve(__dirname, '../../../src/assets');

/**
 * Resuelve una URL o ruta relativa al sistema de archivos local
 */
function resolverRutaLocal(url) {
  if (!url) return null;
  let clean = url.replace(/^https?:\/\/[^\/]+/, '');
  clean = clean.split('?')[0].split('#')[0];

  if (clean.startsWith('/assets/')) {
    const p1 = path.join(ASSETS_DIR, clean.replace('/assets/', ''));
    if (fs.existsSync(p1)) return p1;
    const p2 = path.join(UPLOADS_DIR, clean.replace('/assets/', ''));
    if (fs.existsSync(p2)) return p2;
    const p3 = path.resolve(__dirname, '../..', clean.substring(1));
    if (fs.existsSync(p3)) return p3;
    const p4 = path.resolve(process.cwd(), 'src/assets', clean.replace('/assets/', ''));
    if (fs.existsSync(p4)) return p4;
  }

  const relUpload = clean.replace(/^\/?uploads\//, '');
  const pUpload = path.join(UPLOADS_DIR, relUpload);
  if (fs.existsSync(pUpload)) return pUpload;

  if (fs.existsSync(clean)) return clean;
  if (fs.existsSync(url)) return url;

  return null;
}

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    // Ampliar maxBuffer a 100MB para evitar que Node.js termine procesos de codificación extensos
    execFile(FFMPEG_BIN, args, { maxBuffer: 100 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        return reject(new Error(`FFmpeg error: ${error.message}\n${stderr}`));
      }
      resolve();
    });
  });
}

async function finalizarMp4ConFaststart(srcPath, dstPath) {
  try {
    await runFFmpeg([
      '-y', '-i', srcPath,
      '-c', 'copy',
      '-movflags', '+faststart',
      dstPath
    ]);
  } catch (e) {
    fs.copyFileSync(srcPath, dstPath);
  }
}

function videoTieneAudio(filePath) {
  return new Promise((resolve) => {
    execFile(FFMPEG_BIN, ['-i', filePath], (err, stdout, stderr) => {
      const output = stderr || '';
      resolve(output.includes('Audio:'));
    });
  });
}

function obtenerDuracionAudio(filePath) {
  return new Promise((resolve) => {
    execFile(FFMPEG_BIN, ['-i', filePath], (err, stdout, stderr) => {
      const match = (stderr || '').match(/Duration:\s*(\d+):(\d+):(\d+\.\d+)/);
      if (match) {
        const secs = parseInt(match[1], 10) * 3600 + parseInt(match[2], 10) * 60 + parseFloat(match[3]);
        resolve(secs);
      } else {
        resolve(4);
      }
    });
  });
}

function escapeXml(unsafe) {
  if (!unsafe) return '';
  return String(unsafe)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/&(amp|lt|gt|quot|apos);/gi, (m) => m.toLowerCase());
}

function esNombreArchivoCrudo(t) {
  if (!t) return false;
  const lower = t.toLowerCase();
  return /^(jpeg|video|img|dsc|rec|recording|photo|audi)[\w\d_\-\.]+/i.test(lower) ||
         /\.(jpg|jpeg|png|mp4|aac|mp3|m4a)$/i.test(lower);
}

// =========================================================================
// MÓDULO 1: RENDERIZADOR DE ÁLBUM VINTAGE CON SHARP (DIARIO DE VIAJE 3D)
// =========================================================================

/**
 * Genera la base del pliego abierto del libro (Mesa, cuero, hojas apiladas, pergamino, lomo con costura)
 */
function generarSvgBaseLibroVintage() {
  return `
    <svg width="1920" height="1080" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <!-- Fondo de mesa de madera cálida con viñeta -->
        <radialGradient id="deskGlow" cx="50%" cy="50%" r="65%">
          <stop offset="0%" stop-color="#2a1c12"/>
          <stop offset="50%" stop-color="#180f09"/>
          <stop offset="100%" stop-color="#0a0604"/>
        </radialGradient>
        <linearGradient id="leatherGrad" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#382115"/>
          <stop offset="100%" stop-color="#1f0f08"/>
        </linearGradient>
        <linearGradient id="parchmentLeft" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#faf6ee"/>
          <stop offset="85%" stop-color="#f5eedc"/>
          <stop offset="100%" stop-color="#d9c7ad"/>
        </linearGradient>
        <linearGradient id="parchmentRight" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#d9c7ad"/>
          <stop offset="15%" stop-color="#f5eedc"/>
          <stop offset="100%" stop-color="#faf6ee"/>
        </linearGradient>
        <linearGradient id="spineShadow" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="rgba(0,0,0,0.4)"/>
          <stop offset="42%" stop-color="rgba(0,0,0,0.1)"/>
          <stop offset="50%" stop-color="rgba(255,255,255,0.18)"/>
          <stop offset="58%" stop-color="rgba(0,0,0,0.1)"/>
          <stop offset="100%" stop-color="rgba(0,0,0,0.4)"/>
        </linearGradient>
      </defs>

      <!-- Mesa de madera -->
      <rect width="1920" height="1080" fill="url(#deskGlow)"/>

      <!-- Cubierta de cuero del libro con relieve -->
      <rect x="68" y="45" width="1784" height="990" rx="18" fill="#000000" opacity="0.65"/>
      <rect x="74" y="48" width="1772" height="984" rx="16" fill="url(#leatherGrad)"/>
      <rect x="80" y="54" width="1760" height="972" rx="12" fill="none" stroke="#8a6528" stroke-width="2" stroke-opacity="0.55"/>

      <!-- Hojas apiladas laterales (grosor) -->
      <rect x="78" y="58" width="16" height="964" rx="2" fill="#d2c1a2"/>
      <rect x="1826" y="58" width="16" height="964" rx="2" fill="#d2c1a2"/>

      <!-- Página izquierda de pergamino -->
      <rect x="94" y="58" width="856" height="964" rx="4" fill="url(#parchmentLeft)"/>

      <!-- Página derecha de pergamino -->
      <rect x="970" y="58" width="856" height="964" rx="4" fill="url(#parchmentRight)"/>

      <!-- Sombras de curvatura hacia el lomo central -->
      <rect x="900" y="58" width="50" height="964" fill="black" opacity="0.12"/>
      <rect x="970" y="58" width="50" height="964" fill="black" opacity="0.12"/>

      <!-- Lomo central con hendidura y costura -->
      <rect x="948" y="58" width="24" height="964" fill="url(#spineShadow)"/>
      <line x1="960" y1="58" x2="960" y2="1022" stroke="#5a3a1c" stroke-width="2" stroke-dasharray="4,8" opacity="0.8"/>

      <!-- Esquineras decorativas doradas en las puntas exteriores -->
      <path d="M 104 90 L 104 68 L 126 68" fill="none" stroke="#bfa15f" stroke-width="3"/>
      <path d="M 1816 90 L 1816 68 L 1794 68" fill="none" stroke="#bfa15f" stroke-width="3"/>
      <path d="M 104 992 L 104 1014 L 126 1014" fill="none" stroke="#bfa15f" stroke-width="3"/>
      <path d="M 1816 992 L 1816 1014 L 1794 1014" fill="none" stroke="#bfa15f" stroke-width="3"/>
    </svg>
  `;
}

function partirTextoEnLineas(texto, maxCharsPorLinea = 60) {
  if (!texto) return [];
  const lineas = [];
  const bloques = String(texto).split('\n');
  for (const bloque of bloques) {
    const palabras = bloque.split(' ');
    let actual = '';
    for (const p of palabras) {
      if (!p) continue;
      if ((actual + ' ' + p).trim().length <= maxCharsPorLinea) {
        actual = (actual + ' ' + p).trim();
      } else {
        if (actual) lineas.push(actual);
        actual = p;
      }
    }
    if (actual) lineas.push(actual);
  }
  return lineas;
}

function dividirTituloEnDosLineas(rawTitulo) {
  if (!rawTitulo) return ['MI VIAJE', ''];
  const t = String(rawTitulo).trim();
  const partes = t.split(' - ');
  if (partes.length >= 3) {
    return [
      partes.slice(0, partes.length - 1).join(' - '),
      '- ' + partes[partes.length - 1]
    ];
  } else if (partes.length === 2 && t.length > 35) {
    return [partes[0], '- ' + partes[1]];
  } else if (t.length > 38) {
    const palabras = t.split(' ');
    let mitad = Math.floor(palabras.length / 2);
    return [
      palabras.slice(0, mitad).join(' '),
      palabras.slice(mitad).join(' ')
    ];
  }
  return [t, ''];
}

function generarSvgCrease(width = 28, height = 900) {
  return `
    <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="creaseGrad" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="rgba(0,0,0,0.48)"/>
          <stop offset="42%" stop-color="rgba(0,0,0,0.12)"/>
          <stop offset="50%" stop-color="rgba(255,255,255,0.15)"/>
          <stop offset="58%" stop-color="rgba(0,0,0,0.12)"/>
          <stop offset="100%" stop-color="rgba(0,0,0,0.48)"/>
        </linearGradient>
      </defs>
      <rect width="${width}" height="${height}" fill="url(#creaseGrad)"/>
      <line x1="${width / 2}" y1="0" x2="${width / 2}" y2="${height}" stroke="#3a2210" stroke-width="1.5" stroke-dasharray="4,8" opacity="0.75"/>
    </svg>
  `;
}

/**
 * Renderiza el Pliego 0 (Portada interior: marco pergamino centrado en modo vintage, o tarjeta cinematográfica 16:9 en modo normal)
 */
async function renderizarPliego0Vintage(baseBookBuf, infoViaje, stats = {}, esc = {}, tmpDir) {
  const rawNombre = esc?.titulo || infoViaje?.nombre || 'Mi Viaje';
  const tituloViaje = String(rawNombre).toUpperCase();
  const descViaje = esc?.descripcion || infoViaje?.descripcion || 'Diario de viaje y recuerdos inolvidables';
  const totRecuerdos = escapeXml(String(stats.totalRecuerdos || '16'));
  const totItinerarios = escapeXml(String(stats.totalItinerarios || '1'));
  const distNum = parseFloat(stats.distanciaTotalKm);
  const distKmTexto = (!isNaN(distNum) && distNum > 0) ? `${distNum.toFixed(2).replace('.', ',')} KM` : '6,12 KM';
  const totalPags = stats.totalPaginas || 15;

  const [linea1, linea2] = dividirTituloEnDosLineas(tituloViaje);

  // MODO ÁLBUM VINTAGE (Libro 3D abierto)
  if (baseBookBuf) {
    const descLineas = partirTextoEnLineas(descViaje, 55);

    const overlaySvg = `
      <svg width="1920" height="1080" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <filter id="cardShadow" x="-10%" y="-10%" width="120%" height="120%">
            <feDropShadow dx="0" dy="8" stdDeviation="14" flood-color="#000000" flood-opacity="0.24"/>
          </filter>
          <linearGradient id="goldLine" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="rgba(191,161,95,0)"/>
            <stop offset="20%" stop-color="#bfa15f"/>
            <stop offset="80%" stop-color="#bfa15f"/>
            <stop offset="100%" stop-color="rgba(191,161,95,0)"/>
          </linearGradient>
          <linearGradient id="goldBtn" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#e2caa0"/>
            <stop offset="100%" stop-color="#bfa15f"/>
          </linearGradient>
        </defs>

        <!-- MARCO PERGAMINO CENTRADO -->
        <g filter="url(#cardShadow)">
          <rect x="560" y="150" width="800" height="750" rx="10" fill="#fefcf6" fill-opacity="0.94" stroke="#bfa15f" stroke-width="2"/>
        </g>

        <!-- Hendidura de pliegue central del libro -->
        <rect x="955" y="152" width="10" height="746" fill="black" opacity="0.08"/>

        <!-- Esquineras decorativas doradas en el marco -->
        <path d="M 574 184 L 574 164 L 594 164" fill="none" stroke="#b8860b" stroke-width="3"/>
        <path d="M 1346 184 L 1346 164 L 1326 164" fill="none" stroke="#b8860b" stroke-width="3"/>
        <path d="M 574 866 L 574 886 L 594 886" fill="none" stroke="#b8860b" stroke-width="3"/>
        <path d="M 1346 866 L 1346 886 L 1326 886" fill="none" stroke="#b8860b" stroke-width="3"/>

        <!-- TÍTULO EN 2 LÍNEAS CENTRADAS -->
        ${linea2 ? `
          <text x="960" y="295" fill="#2b1810" font-family="Cinzel, Georgia, serif" font-size="29" font-weight="bold" text-anchor="middle" letter-spacing="2">${escapeXml(linea1)}</text>
          <text x="960" y="340" fill="#2b1810" font-family="Cinzel, Georgia, serif" font-size="26" font-weight="bold" text-anchor="middle" letter-spacing="2">${escapeXml(linea2)}</text>
        ` : `
          <text x="960" y="315" fill="#2b1810" font-family="Cinzel, Georgia, serif" font-size="32" font-weight="bold" text-anchor="middle" letter-spacing="2">${escapeXml(linea1)}</text>
        `}

        <!-- LÍNEA DIVISORIA DORADA -->
        <rect x="680" y="380" width="560" height="2" fill="url(#goldLine)"/>

        <!-- 3 STATS PILLS -->
        <g transform="translate(660, 420)">
          <!-- Pill 1: Recuerdos -->
          <rect x="0" y="0" width="180" height="82" rx="8" fill="#ffffff" fill-opacity="0.92" stroke="#bfa15f" stroke-width="1.4"/>
          <text x="90" y="44" fill="#8b5a2b" font-family="Cinzel, Georgia, serif" font-size="30" font-weight="bold" text-anchor="middle">${totRecuerdos}</text>
          <text x="90" y="70" fill="#7a6048" font-family="Georgia, serif" font-size="13" text-anchor="middle" letter-spacing="1">RECUERDOS</text>

          <!-- Pill 2: Itinerarios -->
          <rect x="210" y="0" width="180" height="82" rx="8" fill="#ffffff" fill-opacity="0.92" stroke="#bfa15f" stroke-width="1.4"/>
          <text x="300" y="44" fill="#8b5a2b" font-family="Cinzel, Georgia, serif" font-size="30" font-weight="bold" text-anchor="middle">${totItinerarios}</text>
          <text x="300" y="70" fill="#7a6048" font-family="Georgia, serif" font-size="13" text-anchor="middle" letter-spacing="1">ITINERARIOS</text>

          <!-- Pill 3: Recorrido -->
          <rect x="420" y="0" width="180" height="82" rx="8" fill="#ffffff" fill-opacity="0.92" stroke="#bfa15f" stroke-width="1.4"/>
          <text x="510" y="44" fill="#8b5a2b" font-family="Cinzel, Georgia, serif" font-size="26" font-weight="bold" text-anchor="middle">${escapeXml(distKmTexto)}</text>
          <text x="510" y="70" fill="#7a6048" font-family="Georgia, serif" font-size="13" text-anchor="middle" letter-spacing="1">RECORRIDO</text>
        </g>

        <!-- TEXTO RESUMEN -->
        ${descLineas.map((l, idx) => `<text x="960" y="${555 + (idx * 28)}" fill="#3d2314" font-family="Georgia, serif" font-size="19" text-anchor="middle">${escapeXml(l)}</text>`).join('\n')}

        <!-- BOTÓN DORADO ABRIR ITINERARIO -->
        <g transform="translate(825, 660)">
          <rect x="0" y="0" width="270" height="48" rx="24" fill="url(#goldBtn)" stroke="#bfa15f" stroke-width="1.5"/>
          <text x="135" y="30" fill="#2b1810" font-family="Cinzel, Georgia, serif" font-size="16" font-weight="bold" text-anchor="middle" letter-spacing="1">ABRIR ITINERARIO  ›</text>
        </g>

        <!-- NÚMERO DE PÁGINA EN ESQUINA -->
        <text x="1335" y="875" fill="#8b6b47" font-family="Cinzel, Georgia, serif" font-size="13" text-anchor="end" opacity="0.65">PÁG. 0 / ${totalPags}</text>
      </svg>
    `;

    return await sharp(baseBookBuf)
      .composite([{ input: Buffer.from(overlaySvg), top: 0, left: 0 }])
      .jpeg({ quality: 92 })
      .toBuffer();
  }

  // MODO NORMAL (PANTALLA COMPLETA 16:9 MODERNA)
  const descLineas = partirTextoEnLineas(descViaje, 65);
  const modernSvg = `
    <svg width="1920" height="1080" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <radialGradient id="bgGrad" cx="50%" cy="50%" r="70%">
          <stop offset="0%" stop-color="#1e1814"/>
          <stop offset="60%" stop-color="#120e0b"/>
          <stop offset="100%" stop-color="#080605"/>
        </radialGradient>
        <linearGradient id="goldLine" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="rgba(223,196,136,0)"/>
          <stop offset="25%" stop-color="#dfc488"/>
          <stop offset="75%" stop-color="#dfc488"/>
          <stop offset="100%" stop-color="rgba(223,196,136,0)"/>
        </linearGradient>
        <linearGradient id="goldBtn" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#dfc488"/>
          <stop offset="100%" stop-color="#bfa15f"/>
        </linearGradient>
        <filter id="glow" x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="6" stdDeviation="12" flood-color="#000000" flood-opacity="0.5"/>
        </filter>
      </defs>

      <!-- Fondo moderno 16:9 con viñeta -->
      <rect width="1920" height="1080" fill="url(#bgGrad)"/>

      <!-- Tarjeta central con efecto cristal oscuro -->
      <g filter="url(#glow)">
        <rect x="420" y="160" width="1080" height="760" rx="16" fill="#1c1612" fill-opacity="0.82" stroke="#dfc488" stroke-width="1.8"/>
      </g>

      <!-- Badge de categoría superior -->
      <g transform="translate(810, 220)">
        <rect x="0" y="0" width="300" height="34" rx="17" fill="#2a1f18" stroke="#bfa15f" stroke-width="1.2"/>
        <text x="150" y="23" fill="#dfc488" font-family="Segoe UI, Roboto, sans-serif" font-size="13" font-weight="600" text-anchor="middle" letter-spacing="2">📖 CUADERNO DE RECUERDOS</text>
      </g>

      <!-- TÍTULO EN 2 LÍNEAS -->
      ${linea2 ? `
        <text x="960" y="325" fill="#ffffff" font-family="Cinzel, Georgia, serif" font-size="36" font-weight="bold" text-anchor="middle" letter-spacing="2">${escapeXml(linea1)}</text>
        <text x="960" y="375" fill="#facc15" font-family="Cinzel, Georgia, serif" font-size="30" font-weight="bold" text-anchor="middle" letter-spacing="2">${escapeXml(linea2)}</text>
      ` : `
        <text x="960" y="345" fill="#ffffff" font-family="Cinzel, Georgia, serif" font-size="38" font-weight="bold" text-anchor="middle" letter-spacing="2">${escapeXml(linea1)}</text>
      `}

      <!-- LÍNEA DIVISORIA DORADA -->
      <rect x="660" y="420" width="600" height="2" fill="url(#goldLine)"/>

      <!-- 3 STATS PILLS MODERNOS -->
      <g transform="translate(570, 465)">
        <!-- Pill 1: Recuerdos -->
        <rect x="0" y="0" width="220" height="92" rx="12" fill="#2a201a" stroke="#bfa15f" stroke-width="1.4"/>
        <text x="110" y="48" fill="#facc15" font-family="Cinzel, Georgia, serif" font-size="34" font-weight="bold" text-anchor="middle">${totRecuerdos}</text>
        <text x="110" y="76" fill="#dfc488" font-family="Segoe UI, Roboto, sans-serif" font-size="14" font-weight="600" text-anchor="middle" letter-spacing="1">RECUERDOS</text>

        <!-- Pill 2: Itinerarios -->
        <rect x="280" y="0" width="220" height="92" rx="12" fill="#2a201a" stroke="#bfa15f" stroke-width="1.4"/>
        <text x="390" y="48" fill="#facc15" font-family="Cinzel, Georgia, serif" font-size="34" font-weight="bold" text-anchor="middle">${totItinerarios}</text>
        <text x="390" y="76" fill="#dfc488" font-family="Segoe UI, Roboto, sans-serif" font-size="14" font-weight="600" text-anchor="middle" letter-spacing="1">ITINERARIOS</text>

        <!-- Pill 3: Recorrido -->
        <rect x="560" y="0" width="220" height="92" rx="12" fill="#2a201a" stroke="#bfa15f" stroke-width="1.4"/>
        <text x="670" y="48" fill="#facc15" font-family="Cinzel, Georgia, serif" font-size="30" font-weight="bold" text-anchor="middle">${escapeXml(distKmTexto)}</text>
        <text x="670" y="76" fill="#dfc488" font-family="Segoe UI, Roboto, sans-serif" font-size="14" font-weight="600" text-anchor="middle" letter-spacing="1">RECORRIDO</text>
      </g>

      <!-- TEXTO RESUMEN -->
      ${descLineas.map((l, idx) => `<text x="960" y="${625 + (idx * 30)}" fill="#e2d8ce" font-family="Segoe UI, Roboto, sans-serif" font-size="20" text-anchor="middle">${escapeXml(l)}</text>`).join('\n')}

      <!-- BOTÓN REPRODUCIR TOUR -->
      <g transform="translate(820, 725)">
        <rect x="0" y="0" width="280" height="52" rx="26" fill="url(#goldBtn)" stroke="#dfc488" stroke-width="1.5"/>
        <text x="140" y="33" fill="#1c140d" font-family="Cinzel, Georgia, serif" font-size="18" font-weight="bold" text-anchor="middle" letter-spacing="1">VIVIR RECORRIDO  ▶</text>
      </g>
    </svg>
  `;

  return await sharp(Buffer.from(modernSvg)).jpeg({ quality: 92 }).toBuffer();
}

/**
 * Renderiza un Pliego de Fotos Vintage (2 fotos o tarjeta con hueco para overlay de vídeo)
 */
async function renderizarPliegoFotosVintage(baseBookBuf, pIzq, pDer, pagIzqNum, pagDerNum) {
  let overlaySvg = `
    <svg width="1920" height="1080" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="cardShadow" x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="6" stdDeviation="10" flood-color="#000000" flood-opacity="0.22"/>
        </filter>
      </defs>
  `;

  const composites = [];

  // 1. PÁGINA IZQUIERDA
  if (pIzq) {
    overlaySvg += `
      <!-- Tarjeta blanca página izquierda -->
      <g filter="url(#cardShadow)">
        <rect x="164" y="130" width="720" height="820" rx="4" fill="#ffffff"/>
      </g>
    `;

    const tit = escapeXml(pIzq.titulo && pIzq.titulo.toLowerCase() !== 'itinerario' ? pIzq.titulo : '');
    const desc = escapeXml(pIzq.descripcion && pIzq.descripcion.toLowerCase() !== 'itinerario' && pIzq.descripcion.length < 55 ? pIzq.descripcion : '');
    const fechaHora = escapeXml(`${pIzq.fecha || ''}${pIzq.hora ? ' · ' + pIzq.hora + ' h' : ''}`);

    overlaySvg += `
      <text x="524" y="750" fill="#2b1810" font-family="Cinzel, Georgia, serif" font-size="22" font-weight="bold" text-anchor="middle">${tit}</text>
      <text x="524" y="780" fill="#8b6b47" font-family="Georgia, serif" font-style="italic" font-size="16" text-anchor="middle">${fechaHora}</text>
      <text x="524" y="810" fill="#5c432d" font-family="Georgia, serif" font-size="16" text-anchor="middle">${desc}</text>
      <text x="140" y="1000" fill="#8b6b47" font-family="Cinzel, Georgia, serif" font-size="15" opacity="0.7">PÁG. ${pagIzqNum}</text>
    `;

    if (pIzq.tipoMedia === 'imagen' && pIzq.url) {
      const local = resolverRutaLocal(pIzq.url);
      if (local && fs.existsSync(local)) {
        try {
          const imgResized = await sharp(local).resize(680, 560, { fit: 'inside' }).toBuffer({ resolveWithObject: true });
          const imgX = 184 + Math.round((680 - imgResized.info.width) / 2);
          const imgY = 150 + Math.round((560 - imgResized.info.height) / 2);

          overlaySvg += `
            <path d="M ${imgX - 2} ${imgY + 16} L ${imgX - 2} ${imgY - 2} L ${imgX + 16} ${imgY - 2}" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
            <path d="M ${imgX + imgResized.info.width + 2} ${imgY + 16} L ${imgX + imgResized.info.width + 2} ${imgY - 2} L ${imgX + imgResized.info.width - 16} ${imgY - 2}" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
            <path d="M ${imgX - 2} ${imgY + imgResized.info.height - 16} L ${imgX - 2} ${imgY + imgResized.info.height + 2} L ${imgX + 16} ${imgY + imgResized.info.height + 2}" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
            <path d="M ${imgX + imgResized.info.width + 2} ${imgY + imgResized.info.height - 16} L ${imgX + imgResized.info.width + 2} ${imgY + imgResized.info.height + 2} L ${imgX + imgResized.info.width - 16} ${imgY + imgResized.info.height + 2}" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
          `;

          composites.push({ input: imgResized.data, top: imgY, left: imgX });
        } catch (e) {
          console.warn('Error procesando imagen izquierda:', e.message);
        }
      }
    } else if (pIzq.tipoMedia === 'video') {
      overlaySvg += `
        <rect x="184" y="150" width="680" height="560" fill="#181412" rx="2"/>
        <path d="M 182 166 L 182 148 L 200 148" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
        <path d="M 866 166 L 866 148 L 848 148" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
        <path d="M 182 694 L 182 712 L 200 712" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
        <path d="M 866 694 L 866 712 L 848 712" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
      `;
    }
  }

  // 2. PÁGINA DERECHA
  if (pDer) {
    overlaySvg += `
      <!-- Tarjeta blanca página derecha -->
      <g filter="url(#cardShadow)">
        <rect x="1036" y="130" width="720" height="820" rx="4" fill="#ffffff"/>
      </g>
    `;

    const tit = escapeXml(pDer.titulo && pDer.titulo.toLowerCase() !== 'itinerario' ? pDer.titulo : '');
    const desc = escapeXml(pDer.descripcion && pDer.descripcion.toLowerCase() !== 'itinerario' && pDer.descripcion.length < 55 ? pDer.descripcion : '');
    const fechaHora = escapeXml(`${pDer.fecha || ''}${pDer.hora ? ' · ' + pDer.hora + ' h' : ''}`);

    overlaySvg += `
      <text x="1396" y="750" fill="#2b1810" font-family="Cinzel, Georgia, serif" font-size="22" font-weight="bold" text-anchor="middle">${tit}</text>
      <text x="1396" y="780" fill="#8b6b47" font-family="Georgia, serif" font-style="italic" font-size="16" text-anchor="middle">${fechaHora}</text>
      <text x="1396" y="810" fill="#5c432d" font-family="Georgia, serif" font-size="16" text-anchor="middle">${desc}</text>
      <text x="1780" y="1000" fill="#8b6b47" font-family="Cinzel, Georgia, serif" font-size="15" text-anchor="end" opacity="0.7">PÁG. ${pagDerNum}</text>
    `;

    if (pDer.tipoMedia === 'imagen' && pDer.url) {
      const local = resolverRutaLocal(pDer.url);
      if (local && fs.existsSync(local)) {
        try {
          const imgResized = await sharp(local).resize(680, 560, { fit: 'inside' }).toBuffer({ resolveWithObject: true });
          const imgX = 1056 + Math.round((680 - imgResized.info.width) / 2);
          const imgY = 150 + Math.round((560 - imgResized.info.height) / 2);

          overlaySvg += `
            <path d="M ${imgX - 2} ${imgY + 16} L ${imgX - 2} ${imgY - 2} L ${imgX + 16} ${imgY - 2}" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
            <path d="M ${imgX + imgResized.info.width + 2} ${imgY + 16} L ${imgX + imgResized.info.width + 2} ${imgY - 2} L ${imgX + imgResized.info.width - 16} ${imgY - 2}" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
            <path d="M ${imgX - 2} ${imgY + imgResized.info.height - 16} L ${imgX - 2} ${imgY + imgResized.info.height + 2} L ${imgX + 16} ${imgY + imgResized.info.height + 2}" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
            <path d="M ${imgX + imgResized.info.width + 2} ${imgY + imgResized.info.height - 16} L ${imgX + imgResized.info.width + 2} ${imgY + imgResized.info.height + 2} L ${imgX + imgResized.info.width - 16} ${imgY + imgResized.info.height + 2}" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
          `;

          composites.push({ input: imgResized.data, top: imgY, left: imgX });
        } catch (e) {
          console.warn('Error procesando imagen derecha:', e.message);
        }
      }
    } else if (pDer.tipoMedia === 'video') {
      overlaySvg += `
        <rect x="1056" y="150" width="680" height="560" fill="#181412" rx="2"/>
        <path d="M 1054 166 L 1054 148 L 1072 148" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
        <path d="M 1738 166 L 1738 148 L 1720 148" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
        <path d="M 1054 694 L 1054 712 L 1072 712" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
        <path d="M 1738 694 L 1738 712 L 1720 712" fill="none" stroke="#bfa15f" stroke-width="3.5"/>
      `;
    }
  } else {
    // Si solo hay página izquierda (impar), página derecha con marco sutil y marca de agua estilo libro
    overlaySvg += `
      <g opacity="0.45">
        <path d="M 1076 200 L 1076 170 L 1106 170" fill="none" stroke="#bfa15f" stroke-width="2"/>
        <path d="M 1716 200 L 1716 170 L 1686 170" fill="none" stroke="#bfa15f" stroke-width="2"/>
        <path d="M 1076 660 L 1076 690 L 1106 690" fill="none" stroke="#bfa15f" stroke-width="2"/>
        <path d="M 1716 660 L 1716 690 L 1686 690" fill="none" stroke="#bfa15f" stroke-width="2"/>
      </g>
      <!-- Watermark pluma sutil en centro -->
      <g transform="translate(1366, 400)" opacity="0.16">
        <path d="M 30 0 C 15 30 0 70 0 110 C 0 140 20 160 40 160 C 50 160 60 145 60 120 C 60 80 45 40 30 0 Z" fill="#8b6b47"/>
        <line x1="30" y1="0" x2="30" y2="175" stroke="#5c432d" stroke-width="2"/>
      </g>
      <text x="1780" y="1000" fill="#8b6b47" font-family="Cinzel, Georgia, serif" font-size="15" text-anchor="end" opacity="0.45">PÁG. ${pagDerNum}</text>
    `;
  }

  overlaySvg += `</svg>`;
  composites.unshift({ input: Buffer.from(overlaySvg), top: 0, left: 0 });

  return await sharp(baseBookBuf).composite(composites).jpeg({ quality: 92 }).toBuffer();
}

/**
 * Genera el SVG del marco de mapa con su cabecera completa (Título, Subtítulo, Distancia km y fecha)
 */
function generarSvgHeaderMapa(titulo = 'Itinerario de Ruta', subtitulo = '', distanciaKm = null, fecha = '', esVintage = true, origenDireccion = '', destinoDireccion = '') {
  const tit = escapeXml(String(titulo || 'Itinerario').toUpperCase());
  const distNum = parseFloat(distanciaKm);
  const badgeDist = (!isNaN(distNum) && distNum > 0) ? `${distNum.toFixed(2).replace('.', ',')} km` : '6,12 km';
  const fechaTexto = escapeXml(fecha || '7 oct 2026');
  const tieneRutas = Boolean(origenDireccion || destinoDireccion);

  if (esVintage) {
    const barHeight = tieneRutas ? 96 : 74;
    return `
      <svg width="1920" height="1080" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <filter id="mapBarShadow" x="-5%" y="-5%" width="110%" height="110%">
            <feDropShadow dx="0" dy="4" stdDeviation="8" flood-color="#000000" flood-opacity="0.45"/>
          </filter>
        </defs>

        <!-- Barra superior flotante de mapa con diseño idéntico al visor del libro -->
        <g filter="url(#mapBarShadow)">
          <rect x="130" y="95" width="1660" height="${barHeight}" rx="10" fill="#140e0a" fill-opacity="0.92" stroke="#dfc488" stroke-width="1.8"/>

          <!-- Título del recorrido -->
          <text x="160" y="128" fill="#ffffff" font-family="Cinzel, Georgia, serif" font-size="22" font-weight="bold">${tit}</text>
          ${tieneRutas ? `
            <g transform="translate(160, 142)">
              ${origenDireccion ? `<text x="0" y="12" fill="#10b981" font-family="'Segoe UI', Roboto, sans-serif" font-size="13" font-weight="bold">A (Salida): <tspan fill="#f1f5f9" font-weight="normal">${escapeXml(origenDireccion)}</tspan></text>` : ''}
              ${destinoDireccion ? `<text x="0" y="32" fill="#ef4444" font-family="'Segoe UI', Roboto, sans-serif" font-size="13" font-weight="bold">B (Llegada): <tspan fill="#f1f5f9" font-weight="normal">${escapeXml(destinoDireccion)}</tspan></text>` : ''}
            </g>
          ` : `
            <text x="160" y="152" fill="#c4a572" font-family="Georgia, serif" font-size="13">${escapeXml(subtitulo || 'Recorrido unificado y vista panorámica')}</text>
          `}

          <!-- Badges a la derecha -->
          <!-- Badge cyan de distancia -->
          <g transform="translate(1420, 118)">
            <rect x="0" y="0" width="180" height="46" rx="23" fill="#0f2937" stroke="#00d2ff" stroke-width="1.5"/>
            <text x="90" y="29" fill="#38bdf8" font-family="Segoe UI, Roboto, sans-serif" font-size="15" font-weight="bold" text-anchor="middle">🛣️ ${badgeDist}</text>
          </g>

          <!-- Badge dorado de fecha -->
          <g transform="translate(1615, 118)">
            <rect x="0" y="0" width="160" height="46" rx="23" fill="#2a1c12" stroke="#dfc488" stroke-width="1.5"/>
            <text x="80" y="29" fill="#facc15" font-family="Segoe UI, Roboto, sans-serif" font-size="14" font-weight="bold" text-anchor="middle">📅 ${fechaTexto}</text>
          </g>
        </g>
      </svg>
    `;
  } else {
    // Modo moderno 16:9
    const headerHeight = tieneRutas ? 210 : 180;
    return `
      <svg width="1920" height="1080" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="headerGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="rgba(10, 14, 20, 0.94)"/>
            <stop offset="70%" stop-color="rgba(10, 14, 20, 0.82)"/>
            <stop offset="100%" stop-color="rgba(10, 14, 20, 0)"/>
          </linearGradient>
          <filter id="pillShadow" x="-5%" y="-5%" width="110%" height="110%">
            <feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#000000" flood-opacity="0.5"/>
          </filter>
        </defs>
        <rect x="0" y="0" width="1920" height="${headerHeight}" fill="url(#headerGrad)"/>
        <g transform="translate(70, 42)">
          <text x="0" y="32" fill="#ffffff" font-family="'Cinzel', 'Outfit', 'Segoe UI', Roboto, sans-serif" font-size="30" font-weight="bold" letter-spacing="1">${tit}</text>

          <g transform="translate(1380, 0)" filter="url(#pillShadow)">
            <rect x="0" y="0" width="180" height="44" rx="22" fill="#0f2937" stroke="#00d2ff" stroke-width="1.6"/>
            <text x="90" y="28" fill="#38bdf8" font-family="'Segoe UI', Roboto, sans-serif" font-size="17" font-weight="bold" text-anchor="middle">🛣️ ${badgeDist}</text>
          </g>
          <g transform="translate(1580, 0)" filter="url(#pillShadow)">
            <rect x="0" y="0" width="170" height="44" rx="22" fill="#2a1c12" stroke="#dfc488" stroke-width="1.6"/>
            <text x="85" y="28" fill="#facc15" font-family="'Segoe UI', Roboto, sans-serif" font-size="16" font-weight="bold" text-anchor="middle">📅 ${fechaTexto}</text>
          </g>

          ${tieneRutas ? `
            <g transform="translate(0, 52)">
              ${origenDireccion ? `
                <g transform="translate(0, 0)">
                  <rect x="0" y="0" width="8" height="24" rx="4" fill="#10b981"/>
                  <text x="18" y="18" fill="#10b981" font-family="'Segoe UI', Roboto, sans-serif" font-size="15" font-weight="bold">A (Salida):</text>
                  <text x="108" y="18" fill="#f1f5f9" font-family="'Segoe UI', Roboto, sans-serif" font-size="15">${escapeXml(origenDireccion)}</text>
                </g>
              ` : ''}
              ${destinoDireccion ? `
                <g transform="translate(0, 28)">
                  <rect x="0" y="0" width="8" height="24" rx="4" fill="#ef4444"/>
                  <text x="18" y="18" fill="#ef4444" font-family="'Segoe UI', Roboto, sans-serif" font-size="15" font-weight="bold">B (Llegada):</text>
                  <text x="122" y="18" fill="#f1f5f9" font-family="'Segoe UI', Roboto, sans-serif" font-size="15">${escapeXml(destinoDireccion)}</text>
                </g>
              ` : ''}
            </g>
          ` : (subtitulo ? `
            <text x="0" y="66" fill="#e2e8f0" font-family="'Segoe UI', Roboto, sans-serif" font-size="19">${escapeXml(subtitulo)}</text>
          ` : '')}
        </g>
      </svg>
    `;
  }
}

/**
 * Renderiza la base del Pliego de Mapa Panorámico (Doble página unificada con hueco para el mapa)
 */
async function renderizarPliegoMapaPanoramicoBase(baseBookBuf) {
  if (!baseBookBuf) {
    return await sharp({
      create: {
        width: 1920,
        height: 1080,
        channels: 4,
        background: { r: 18, g: 14, b: 11, alpha: 1 }
      }
    }).jpeg({ quality: 92 }).toBuffer();
  }
  return baseBookBuf;
}

/**
 * Renderiza el Pliego de Carta Manuscrita
 */
async function renderizarPliegoCartaVintage(baseBookBuf, carta = {}) {
  const tit = escapeXml(carta.titulo || 'Diario de Viaje');
  const fecha = escapeXml(carta.fecha || '');
  const texto = carta.descripcion || '';
  const lineas = partirTextoEnLineas(texto, 46);

  const overlaySvg = Buffer.from(`
    <svg width="1920" height="1080" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="cardShadow" x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="6" stdDeviation="10" flood-color="#000000" flood-opacity="0.22"/>
        </filter>
      </defs>

      <!-- Tarjeta pergamino carta en página izquierda -->
      <g filter="url(#cardShadow)">
        <rect x="164" y="130" width="720" height="820" rx="4" fill="#faf4e8" stroke="#d5c19d" stroke-width="1.5"/>
      </g>

      <text x="524" y="220" fill="#2b1810" font-family="Cinzel, Georgia, serif" font-size="30" font-weight="bold" text-anchor="middle">${tit}</text>
      ${fecha ? `<text x="524" y="260" fill="#8b6b47" font-family="Georgia, serif" font-style="italic" font-size="18" text-anchor="middle">${fecha}</text>` : ''}
      <line x1="324" y1="290" x2="724" y2="290" stroke="#bfa15f" stroke-width="1.5"/>

      <!-- Líneas de texto legibles renderizadas con SVG puro -->
      <g>
        ${lineas.map((l, idx) => `<text x="524" y="${340 + (idx * 30)}" fill="#3d2a1b" font-family="Georgia, serif" font-size="20" text-anchor="middle">${escapeXml(l)}</text>`).join('\n')}
      </g>

      <text x="524" y="900" fill="#8b6b47" font-family="Georgia, serif" font-style="italic" font-size="18" text-anchor="middle">— Diario de viaje —</text>
    </svg>
  `);

  return await sharp(baseBookBuf).composite([{ input: overlaySvg, top: 0, left: 0 }]).jpeg({ quality: 92 }).toBuffer();
}

// =========================================================================
// MÓDULO 2: RENDERIZADOR DE MODO VÍDEO (PANTALLA COMPLETA 16:9 MODERNA)
// =========================================================================

/**
 * Renderiza una foto en Modo Vídeo moderno (1920x1080)
 * Si no es 16:9 pura, aplica fondo ambiental desenfocado de la propia imagen + subtítulo inferior cinematográfico
 */
async function renderizarFotoModoVideo(imagePath, esc = {}, opciones = {}) {
  const bg = await sharp(imagePath)
    .resize(1920, 1080, { fit: 'cover' })
    .blur(25)
    .modulate({ brightness: 0.65 })
    .toBuffer();

  const fg = await sharp(imagePath)
    .resize(1600, 900, { fit: 'inside' })
    .toBuffer({ resolveWithObject: true });

  const fgX = Math.round((1920 - fg.info.width) / 2);
  const fgY = Math.round((960 - fg.info.height) / 2) + 15;

  // Nunca se muestra el nombre del archivo: frase (si la hay) + hora, punto del camino y progreso
  const esNombreArchivo = (t) => /\.(jpe?g|png|heic|webp|gif|mp4|mov|webm|m4a|mp3|aac|wav|ogg)\s*$/i.test(t || '');
  const limpio = (t) => (t && !esNombreArchivo(t) && t.toLowerCase() !== 'itinerario') ? t.trim() : '';
  const frase = limpio(esc.descripcion) || limpio(esc.titulo);
  const momento = esc.momento || null;
  const lineaDatos = momento
    ? [momento.fecha, momento.linea].filter(Boolean).join(' · ')
    : `${esc.fecha || ''}${esc.hora ? ' · ' + esc.hora + ' h' : ''}`;
  const hito = momento && momento.hito ? momento.hito.toUpperCase() : '';
  const progreso = momento && typeof momento.progreso === 'number' ? Math.max(0, Math.min(1, momento.progreso)) : null;

  let textoSvg = '';
  if (frase || lineaDatos || hito) {
    const fuente = 'Segoe UI, Roboto, Helvetica, Arial, sans-serif';
    const lineasFrase = frase ? partirTextoEnLineas(frase, 78).slice(0, 2) : [];
    if (frase && partirTextoEnLineas(frase, 78).length > 2) lineasFrase[1] += '…';

    const baseDatos = progreso !== null ? 1022 : 1046;
    let y = baseDatos - 46 - (lineasFrase.length - 1) * 46;
    const partesFrase = lineasFrase.map((l) => {
      const t = `<text x="100" y="${y}" fill="#ffffff" font-family="${fuente}" font-size="36" font-weight="600">${escapeXml(l)}</text>`;
      y += 46;
      return t;
    }).join('');
    const yHito = baseDatos - 46 - lineasFrase.length * 46 + (lineasFrase.length ? 0 : 8);

    textoSvg = `
      <defs>
        <linearGradient id="grad" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="rgba(0,0,0,0)"/>
          <stop offset="35%" stop-color="rgba(0,0,0,0.6)"/>
          <stop offset="100%" stop-color="rgba(0,0,0,0.92)"/>
        </linearGradient>
      </defs>
      <rect x="0" y="820" width="1920" height="260" fill="url(#grad)"/>
      ${hito ? `<text x="100" y="${yHito}" fill="#facc15" font-family="${fuente}" font-size="24" font-weight="800" letter-spacing="3">✦ ${escapeXml(hito)}</text>` : ''}
      ${partesFrase}
      ${lineaDatos ? `<text x="100" y="${baseDatos}" fill="#f1e6cc" font-family="${fuente}" font-size="28" font-weight="500">${escapeXml(lineaDatos)}</text>` : ''}
      ${progreso !== null ? `
        <rect x="100" y="1046" width="1720" height="6" rx="3" fill="rgba(255,255,255,0.28)"/>
        <rect x="100" y="1046" width="${Math.round(1720 * progreso)}" height="6" rx="3" fill="#facc15"/>
        <circle cx="${100 + Math.round(1720 * progreso)}" cy="1049" r="11" fill="#facc15" stroke="#ffffff" stroke-width="3"/>
      ` : ''}
    `;
  }

  const lowerThird = Buffer.from(`<svg width="1920" height="1080" xmlns="http://www.w3.org/2000/svg">${textoSvg}</svg>`);

  // Para el zoom, el texto va en una capa aparte: así la foto se mueve y los datos quedan quietos
  if (opciones.separarTexto) {
    return {
      base: await sharp(bg).composite([{ input: fg.data, top: fgY, left: fgX }]).jpeg({ quality: 92 }).toBuffer(),
      texto: await sharp(lowerThird).png().toBuffer()
    };
  }

  return await sharp(bg)
    .composite([
      { input: fg.data, top: fgY, left: fgX },
      { input: lowerThird, top: 0, left: 0 }
    ])
    .jpeg({ quality: 90 })
    .toBuffer();
}

/**
 * Filtro de acercamiento suave y sin temblor.
 * zoompan redondea la posición a píxeles enteros; si trabaja sobre la imagen a su tamaño final la foto
 * "tiembla". Ampliándola primero 3 veces, ese redondeo queda por debajo de lo visible.
 * El acercamiento es corto (4 %) y repartido de forma uniforme durante toda la escena.
 */
function filtroZoomSuave(frames) {
  return `[0:v]scale=5760:3240:flags=bicubic,format=yuv444p,` +
    `zoompan=z='1+0.04*on/${frames}':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30[z];` +
    `[z][1:v]overlay=0:0,format=yuv420p[v]`;
}

// =========================================================================
// MÓDULO 3: GENERADOR PRINCIPAL DE LA PELÍCULA
// =========================================================================

async function generarPeliculaViaje(viajeId, secuencia, configuracion = {}, infoViaje = {}, audioViajeUrl = null, itinerariosAudio = {}) {
  console.log(`🎬 [PeliculaServer] Iniciando generación para Viaje ID: ${viajeId}. Total escenas recibidas: ${secuencia?.length || 0}`);
  const t0 = Date.now();

  const sessionFolder = `temp_pelicula_${viajeId}_${Date.now()}_${Math.random().toString(36).substring(7)}`;
  const tmpDir = path.join(UPLOADS_DIR, sessionFolder);
  fs.mkdirSync(tmpDir, { recursive: true });

  // MP4 Export: Modern full-screen sequential mode (fotos una por una, sin libro vintage ni paso de páginas)
  const esVintage = false;
  const esWhatsapp = configuracion.calidad === 'whatsapp';

  console.log(`🎬 [PeliculaServer] Perfil seleccionado: MODO VÍDEO 16:9 SECUENCIAL (Fotos individuales). Calidad: ${esWhatsapp ? 'WhatsApp Móvil' : 'Alta fidelidad'}`);

  try {
    // 1. Filtrar escenas vacías
    const escenasValidas = [];
    for (const esc of secuencia || []) {
      if (!esc) continue;
      escenasValidas.push(esc);
    }

    if (escenasValidas.length === 0) {
      throw new Error('No hay escenas multimedia válidas para componer la película.');
    }

    // 2. Pre-generar base del libro vintage en memoria si estamos en Modo Vintage
    let baseBookBuf = null;
    if (esVintage && sharp) {
      baseBookBuf = await sharp(Buffer.from(generarSvgBaseLibroVintage())).jpeg({ quality: 92 }).toBuffer();
    }

    // 3. Procesar escenas por lotes normalizados a 1920x1080 @ 30fps
    const segmentosGenerados = [];
    const limitConcurrency = 4;

    for (let i = 0; i < escenasValidas.length; i += limitConcurrency) {
      const chunk = escenasValidas.slice(i, i + limitConcurrency);

      await Promise.all(chunk.map(async (esc, chunkIdx) => {
        const globalIdx = i + chunkIdx;
        const segName = `seg_${String(globalIdx).padStart(4, '0')}.mp4`;
        const segPath = path.join(tmpDir, segName);

        // ===============================================================
        // CASO A: INTRO 3D O OUTRO 3D CINEMÁTICA EN MP4
        // ===============================================================
        if (esc.esIntro3D || esc.esOutro3D) {
          let localMedia = resolverRutaLocal(esc.url);
          if (!localMedia || !fs.existsSync(localMedia)) {
            const fallbackAsset = esc.esIntro3D ? '/assets/videos/intro-libro-3d.mp4' : '/assets/videos/outro-libro-3d.mp4';
            localMedia = resolverRutaLocal(fallbackAsset);
          }

          if (localMedia && fs.existsSync(localMedia)) {
            const tieneAudio = await videoTieneAudio(localMedia);
            const args = ['-y', '-i', localMedia];
            const vfIntro = 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black,fps=30,tpad=stop_mode=clone:stop_duration=12';
            if (tieneAudio) {
              args.push(
                '-vf', vfIntro,
                '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-ar', '44100', '-ac', '2',
                '-shortest',
                segPath
              );
            } else {
              args.push(
                '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
                '-vf', vfIntro,
                '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-ar', '44100', '-ac', '2',
                '-t', '10.5',
                segPath
              );
            }

            await runFFmpeg(args);
            segmentosGenerados.push({
              index: globalIdx,
              path: segPath,
              esc,
              tieneAudioPropio: false // La intro/outro se integra en la banda sonora
            });
            return;
          }
        }

        // ===============================================================
        // CASO B: PLIEGO 0 (INTRODUCCIÓN DEL LIBRO VINTAGE)
        // ===============================================================
        if (esc.tipo === 'spread_intro') {
          const dur = esc.duracion || 6.0;
          const stats = {
            totalRecuerdos: esc.totalRecuerdos,
            totalItinerarios: esc.totalItinerarios,
            distanciaTotalKm: esc.distanciaTotalKm,
            totalPaginas: esc.totalPaginas
          };
          const spread0Buf = await renderizarPliego0Vintage(baseBookBuf, infoViaje, stats, esc, tmpDir);
          const spread0Img = path.join(tmpDir, `spread_intro_${globalIdx}.jpg`);
          fs.writeFileSync(spread0Img, spread0Buf);

          await runFFmpeg([
            '-y',
            '-loop', '1', '-t', String(dur), '-i', spread0Img,
            '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
            '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-ar', '44100', '-ac', '2',
            segPath
          ]);

          segmentosGenerados.push({ index: globalIdx, path: segPath, esc, tieneAudioPropio: false });
          return;
        }

        // ===============================================================
        // CASO C: PLIEGO DE FOTOS VINTAGE (2 PÁGINAS)
        // ===============================================================
        if (esc.tipo === 'spread_fotos') {
          const pIzq = esc.paginaIzquierda;
          const pDer = esc.paginaDerecha;
          const numIzq = pIzq?.numeroPagina || (globalIdx * 2);
          const numDer = pDer?.numeroPagina || (numIzq + 1);

          const esVidIzq = pIzq?.tipoMedia === 'video';
          const esVidDer = pDer?.tipoMedia === 'video';

          const spreadBuf = await renderizarPliegoFotosVintage(baseBookBuf, pIzq, pDer, numIzq, numDer);
          const spreadImg = path.join(tmpDir, `spread_base_${globalIdx}.jpg`);
          fs.writeFileSync(spreadImg, spreadBuf);

          // Si ninguna de las dos páginas es vídeo: imagen estática fluida con zoom cinemático opcional
          if (!esVidIzq && !esVidDer) {
            const dur = esc.duracion || 4;
            const aplicarZoom = configuracion.zoomAutomatico !== false && configuracion.modoZoomCinematico !== false;

            if (aplicarZoom) {
              const frames = Math.round(dur * 30);
              const vf = `zoompan=z='min(zoom+0.00065,1.08)':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30`;
              await runFFmpeg([
                '-y',
                '-i', spreadImg,
                '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
                '-vf', vf,
                '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-ar', '44100', '-ac', '2',
                '-t', String(dur),
                segPath
              ]);
            } else {
              await runFFmpeg([
                '-y',
                '-loop', '1', '-t', String(dur), '-i', spreadImg,
                '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
                '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-ar', '44100', '-ac', '2',
                segPath
              ]);
            }
            segmentosGenerados.push({ index: globalIdx, path: segPath, esc, tieneAudioPropio: false });
            return;
          }

          // Si una página es vídeo de usuario: reproducir el vídeo dentro de su tarjeta
          const vidEsc = esVidDer ? pDer : pIzq;
          const localVid = resolverRutaLocal(vidEsc.url);
          const overlayX = esVidDer ? 1056 : 184;
          const overlayY = 150;

          if (localVid && fs.existsSync(localVid)) {
            const durVid = await obtenerDuracionAudio(localVid);
            const dur = Math.max(3, durVid);
            const tieneAudio = await videoTieneAudio(localVid);

            const filterComplex = `[1:v]scale=680:560:force_original_aspect_ratio=decrease,pad=680:560:(ow-iw)/2:(oh-ih)/2:color=black[fg];[0:v][fg]overlay=${overlayX}:${overlayY}[v]`;

            let args = [];
            if (tieneAudio) {
              args = [
                '-y',
                '-loop', '1', '-t', String(dur), '-i', spreadImg,
                '-i', localVid,
                '-filter_complex', filterComplex,
                '-map', '[v]',
                '-map', '1:a',
                '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-ar', '44100', '-ac', '2',
                '-t', String(dur),
                segPath
              ];
            } else {
              args = [
                '-y',
                '-loop', '1', '-t', String(dur), '-i', spreadImg,
                '-i', localVid,
                '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
                '-filter_complex', filterComplex,
                '-map', '[v]',
                '-map', '2:a',
                '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-ar', '44100', '-ac', '2',
                '-t', String(dur),
                segPath
              ];
            }

            await runFFmpeg(args);
            segmentosGenerados.push({ index: globalIdx, path: segPath, esc, tieneAudioPropio: tieneAudio });
            return;
          } else {
            // Fallback si el archivo de vídeo no estuviera disponible en disco
            const dur = 4;
            await runFFmpeg([
              '-y',
              '-loop', '1', '-t', String(dur), '-i', spreadImg,
              '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
              '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
              '-c:a', 'aac', '-ar', '44100', '-ac', '2',
              segPath
            ]);
            segmentosGenerados.push({ index: globalIdx, path: segPath, esc, tieneAudioPropio: false });
            return;
          }
        }

        // ===============================================================
        // CASO D: PLIEGO DE MAPA PANORÁMICO (DOBLE PÁGINA O 16:9 FULLSCREEN)
        // ===============================================================
        if (esc.tipo === 'spread_mapa') {
          let localMedia = resolverRutaLocal(esc.url);
          const dur = esc.duracion || 5;
          const esVideo = esc.esMapaAnimado || (localMedia && /\.mp4$/i.test(localMedia));

          // Pre-generar recursos de montaje
          const mapBaseBuf = await renderizarPliegoMapaPanoramicoBase(baseBookBuf);
          const mapBaseImg = path.join(tmpDir, `spread_map_base_${globalIdx}.jpg`);
          fs.writeFileSync(mapBaseImg, mapBaseBuf);

          const creaseSvgBuf = Buffer.from(generarSvgCrease(28, 900));
          const creaseSvgPath = path.join(tmpDir, `crease_${globalIdx}.png`);
          await sharp(creaseSvgBuf).png().toFile(creaseSvgPath);

          const headerSvgStr = generarSvgHeaderMapa(esc.titulo, esc.descripcion, esc.distanciaKm, esc.fecha, esVintage, esc.origenDireccion, esc.destinoDireccion);
          const headerSvgBuf = Buffer.from(headerSvgStr);
          const headerSvgPath = path.join(tmpDir, `spread_map_hdr_${globalIdx}.png`);
          await sharp(headerSvgBuf).png().toFile(headerSvgPath);

          if (localMedia && fs.existsSync(localMedia)) {
            if (esVideo) {
              const durVid = await obtenerDuracionAudio(localMedia);
              const durFinal = durVid > 0 ? durVid : dur;
              const tieneAudio = await videoTieneAudio(localMedia);

              let args = [];
              if (esVintage) {
                // Modo Vintage: el vídeo de la ruta se monta en el pliego interior (1700x900) con el pliegue central del libro y SIN cabecera artificial (el vídeo ya tiene su telemetría nativa)
                const filterComplex = '[1:v]scale=1700:900:force_original_aspect_ratio=increase,crop=1700:900[mapfg];[0:v][mapfg]overlay=110:90[bookmap];[bookmap][2:v]overlay=946:90[v]';
                if (tieneAudio) {
                  args = [
                    '-y',
                    '-loop', '1', '-t', String(durFinal), '-i', mapBaseImg,
                    '-i', localMedia,
                    '-loop', '1', '-t', String(durFinal), '-i', creaseSvgPath,
                    '-filter_complex', filterComplex,
                    '-map', '[v]',
                    '-map', '1:a',
                    '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
                    '-c:a', 'aac', '-ar', '44100', '-ac', '2',
                    '-t', String(durFinal),
                    segPath
                  ];
                } else {
                  args = [
                    '-y',
                    '-loop', '1', '-t', String(durFinal), '-i', mapBaseImg,
                    '-i', localMedia,
                    '-loop', '1', '-t', String(durFinal), '-i', creaseSvgPath,
                    '-f', 'lavfi', '-t', String(durFinal), '-i', 'anullsrc=r=44100:cl=stereo',
                    '-filter_complex', filterComplex,
                    '-map', '[v]',
                    '-map', '3:a',
                    '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
                    '-c:a', 'aac', '-ar', '44100', '-ac', '2',
                    '-t', String(durFinal),
                    segPath
                  ];
                }
              } else {
                // Modo Normal (16:9 Pantalla Completa): el vídeo de la ruta se reproduce a toda pantalla con su telemetría nativa
                const vf = 'scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080';
                if (tieneAudio) {
                  args = [
                    '-y',
                    '-i', localMedia,
                    '-vf', vf,
                    '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
                    '-c:a', 'aac', '-ar', '44100', '-ac', '2',
                    '-t', String(durFinal),
                    segPath
                  ];
                } else {
                  args = [
                    '-y',
                    '-i', localMedia,
                    '-f', 'lavfi', '-t', String(durFinal), '-i', 'anullsrc=r=44100:cl=stereo',
                    '-vf', vf,
                    '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
                    '-c:a', 'aac', '-ar', '44100', '-ac', '2',
                    '-t', String(durFinal),
                    segPath
                  ];
                }
              }

              await runFFmpeg(args);
            } else {
              // Imagen estática de mapa (Mapa General panorámico)
              let compositeMapBuf;
              if (esVintage) {
                // Modo Vintage: mapa llena el interior (1700x900) con pliegue central y cabecera flotante superior
                const imgMapaResized = await sharp(localMedia).resize(1700, 900, { fit: 'cover' }).toBuffer();
                compositeMapBuf = await sharp(mapBaseImg)
                  .composite([
                    { input: imgMapaResized, top: 90, left: 110 },
                    { input: creaseSvgBuf, top: 90, left: 946 },
                    { input: headerSvgBuf, top: 0, left: 0 }
                  ])
                  .jpeg({ quality: 92 })
                  .toBuffer();
              } else {
                // Modo Normal: mapa panorámico a 1920x1080 pantalla completa con cabecera moderna
                const imgMapaResized = await sharp(localMedia).resize(1920, 1080, { fit: 'cover' }).toBuffer();
                compositeMapBuf = await sharp(imgMapaResized)
                  .composite([{ input: headerSvgBuf, top: 0, left: 0 }])
                  .jpeg({ quality: 92 })
                  .toBuffer();
              }

              const fullMapImg = path.join(tmpDir, `map_full_${globalIdx}.jpg`);
              fs.writeFileSync(fullMapImg, compositeMapBuf);

              await runFFmpeg([
                '-y',
                '-loop', '1', '-t', String(dur), '-i', fullMapImg,
                '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
                '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-ar', '44100', '-ac', '2',
                segPath
              ]);
            }
          } else {
            // Marco de mapa sin archivo renderizado pero con la cabecera visible
            const emptyMapBuf = await sharp(mapBaseImg)
              .composite([{ input: headerSvgBuf, top: 0, left: 0 }])
              .jpeg({ quality: 90 })
              .toBuffer();
            const emptyMapImg = path.join(tmpDir, `map_empty_${globalIdx}.jpg`);
            fs.writeFileSync(emptyMapImg, emptyMapBuf);

            await runFFmpeg([
              '-y',
              '-loop', '1', '-t', String(dur), '-i', emptyMapImg,
              '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
              '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
              '-c:a', 'aac', '-ar', '44100', '-ac', '2',
              segPath
            ]);
          }

          segmentosGenerados.push({ index: globalIdx, path: segPath, esc, tieneAudioPropio: false });
          return;
        }

        // ===============================================================
        // CASO E: PLIEGO DE CARTA MANUSCRITA VINTAGE
        // ===============================================================
        if (esc.tipo === 'spread_carta') {
          const dur = esc.duracion || 6.0;
          const cartaBuf = await renderizarPliegoCartaVintage(baseBookBuf, esc);
          const cartaImg = path.join(tmpDir, `spread_carta_${globalIdx}.jpg`);
          fs.writeFileSync(cartaImg, cartaBuf);

          await runFFmpeg([
            '-y',
            '-loop', '1', '-t', String(dur), '-i', cartaImg,
            '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
            '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-ar', '44100', '-ac', '2',
            segPath
          ]);

          segmentosGenerados.push({ index: globalIdx, path: segPath, esc, tieneAudioPropio: false });
          return;
        }

        // ===============================================================
        // CASO F: MODO VÍDEO (ESCENAS INDIVIDUALES EN PANTALLA COMPLETA 16:9)
        // ===============================================================
        let localMedia = resolverRutaLocal(esc.url);

        // F.1 VÍDEO (De usuario o de animación de ruta)
        if (esc.tipo === 'video' || esc.esMapaAnimado) {
          if (!localMedia || !fs.existsSync(localMedia)) {
            console.warn(`⚠️ Vídeo no encontrado: ${esc.url}`);
            return;
          }

          const tieneAudio = await videoTieneAudio(localMedia);
          const esRuta = esc.esMapaAnimado || esc.tipoTransporte;
          const vf = esRuta
            ? 'scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080'
            : 'split[main][bg];[bg]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,boxblur=25:5[bgblur];[main]scale=1920:1080:force_original_aspect_ratio=decrease[fg];[bgblur][fg]overlay=(W-w)/2:(H-h)/2';

          const args = ['-y', '-i', localMedia];
          if (tieneAudio) {
            args.push(
              '-vf', vf,
              '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
              '-c:a', 'aac', '-ar', '44100', '-ac', '2',
              segPath
            );
          } else {
            args.push(
              '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
              '-vf', vf,
              '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
              '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-shortest',
              segPath
            );
          }

          await runFFmpeg(args);
          segmentosGenerados.push({ index: globalIdx, path: segPath, esc, tieneAudioPropio: tieneAudio });
          return;
        }

        // F.2 IMAGEN (Foto individual en pantalla completa moderna)
        if (esc.tipo === 'imagen') {
          if (!localMedia || !fs.existsSync(localMedia)) {
            console.warn(`⚠️ Imagen no encontrada: ${esc.url}`);
            return;
          }

          const dur = esc.duracion || 3.5;
          const aplicarZoom = configuracion.zoomAutomatico !== false;
          let imgFrameBuf = null;
          let textoFrameBuf = null;

          if (sharp) {
            try {
              if (aplicarZoom) {
                const capas = await renderizarFotoModoVideo(localMedia, esc, { separarTexto: true });
                imgFrameBuf = capas.base;
                textoFrameBuf = capas.texto;
              } else {
                imgFrameBuf = await renderizarFotoModoVideo(localMedia, esc);
              }
            } catch (e) {
              console.warn('Fallback imagen sharp:', e.message);
            }
          }

          if (imgFrameBuf) {
            const frameImgPath = path.join(tmpDir, `modern_frame_${globalIdx}.jpg`);
            fs.writeFileSync(frameImgPath, imgFrameBuf);

            if (aplicarZoom) {
              const frames = Math.round(dur * 30);
              const textoPath = path.join(tmpDir, `modern_text_${globalIdx}.png`);
              fs.writeFileSync(textoPath, textoFrameBuf);
              await runFFmpeg([
                '-y',
                '-i', frameImgPath,
                '-i', textoPath,
                '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
                '-filter_complex', filtroZoomSuave(frames),
                '-map', '[v]',
                '-map', '2:a',
                '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-ar', '44100', '-ac', '2',
                '-t', String(dur),
                segPath
              ]);
            } else {
              await runFFmpeg([
                '-y',
                '-loop', '1', '-t', String(dur), '-i', frameImgPath,
                '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
                '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-ar', '44100', '-ac', '2',
                segPath
              ]);
            }
          } else {
            // Fallback con FFmpeg directo
            const vf = 'split[main][bg];[bg]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,boxblur=25:5[bgblur];[main]scale=1600:900:force_original_aspect_ratio=decrease[fg];[bgblur][fg]overlay=(W-w)/2:(H-h)/2';
            await runFFmpeg([
              '-y',
              '-loop', '1', '-t', String(dur), '-i', localMedia,
              '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
              '-vf', vf,
              '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
              '-c:a', 'aac', '-ar', '44100', '-ac', '2',
              segPath
            ]);
          }

          segmentosGenerados.push({ index: globalIdx, path: segPath, esc, tieneAudioPropio: false });
          return;
        }

        // F.3 MAPA RESUMEN ESTRUCTURAL EN MODO VÍDEO CON CABECERA SUPERIOR
        if (esc.tipo === 'mapa_resumen') {
          if (!localMedia || !fs.existsSync(localMedia)) return;
          const dur = esc.duracion || 5;

          const esSubtramo = esc.esRecorridoSubtramo || esc.badgeOrden === 'Recorrido' || (esc.id && String(esc.id).startsWith('ruta-dibujo-'));

          if (esSubtramo) {
            // 🌟 Recorrido de tramo: la foto ya tiene la cartografía satélite, el avatar, los pines A y B con sus tarjetas flotantes y el HUD nativo idéntico a la app.
            await runFFmpeg([
              '-y',
              '-loop', '1', '-t', String(dur), '-i', localMedia,
              '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
              '-vf', 'scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080',
              '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
              '-c:a', 'aac', '-ar', '44100', '-ac', '2',
              '-t', String(dur),
              segPath
            ]);

            segmentosGenerados.push({ index: globalIdx, path: segPath, esc, tieneAudioPropio: false });
            return;
          }

          const headerSvgStr = generarSvgHeaderMapa(esc.titulo, esc.descripcion, esc.distanciaKm, esc.fecha, false, esc.origenDireccion, esc.destinoDireccion);
          const headerSvgBuf = Buffer.from(headerSvgStr);
          const headerPath = path.join(tmpDir, `modern_map_hdr_${globalIdx}.png`);
          await sharp(headerSvgBuf).png().toFile(headerPath);

          await runFFmpeg([
            '-y',
            '-loop', '1', '-t', String(dur), '-i', localMedia,
            '-i', headerPath,
            '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
            '-filter_complex', '[0:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080[bg];[bg][1:v]overlay=0:0[v]',
            '-map', '[v]',
            '-map', '2:a',
            '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-ar', '44100', '-ac', '2',
            '-t', String(dur),
            segPath
          ]);

          segmentosGenerados.push({ index: globalIdx, path: segPath, esc, tieneAudioPropio: false });
          return;
        }

        // F.4 NOTA DE VOZ (AUDIO CON LÍMITE DE DURACIÓN DE SEGURIDAD)
        if (esc.tipo === 'audio') {
          if (!localMedia || !fs.existsSync(localMedia)) return;
          const durReal = await obtenerDuracionAudio(localMedia);
          const maxDurAudio = configuracion.maxDuracionAudioSegundos || 30;
          const durFinal = Math.min(Math.max(3.5, durReal), maxDurAudio);
          const fadeStart = Math.max(0, durFinal - 1.5);

          await runFFmpeg([
            '-y',
            '-f', 'lavfi', '-t', String(durFinal), '-i', `color=c=0x18120e:s=1920x1080:d=${durFinal}`,
            '-i', localMedia,
            '-filter_complex', `[1:a]atrim=0:${durFinal},afade=t=out:st=${fadeStart.toFixed(2)}:d=1.5,asplit=2[a1][a2];[a2]showwaves=s=1600x260:mode=cline:colors=0xdfc488:scale=cbrt[waves];[0:v][waves]overlay=160:H-360[v]`,
            '-map', '[v]',
            '-map', '[a1]',
            '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-ar', '44100', '-ac', '2',
            '-t', String(durFinal),
            segPath
          ]);

          segmentosGenerados.push({ index: globalIdx, path: segPath, esc, tieneAudioPropio: true });
          return;
        }

        // F.5 CARTA EN MODO VÍDEO (Tarjeta de Introducción con Desglose de Transporte)
        if (esc.tipo === 'carta') {
          const dur = 6;
          const tit = escapeXml(esc.titulo || 'Diario de Viaje');
          const desc = esc.descripcion || '';

          // Si el título es una ruta larga con varias localidades, particionar y escalar para encuadre óptimo
          const lineasTit = partirTextoEnLineas(tit, 48);
          const fontSizeTit = lineasTit.length > 2 ? 22 : (lineasTit.length > 1 ? 26 : 30);
          const lineGapTit = fontSizeTit + 8;
          const startYTit = lineasTit.length > 1 ? (210 - (lineasTit.length - 1) * (lineGapTit / 2)) : 210;
          const sepY = startYTit + (lineasTit.length * lineGapTit) + 4;

          // Obtener desglose de movilidad si existe
          const desgloseRaw = (esc.desgloseTransporte && Array.isArray(esc.desgloseTransporte) && esc.desgloseTransporte.length > 0)
            ? esc.desgloseTransporte
            : (infoViaje?.desglose_transporte || infoViaje?.desgloseTransporte || []);

          let desgloseItems = [];
          if (Array.isArray(desgloseRaw)) {
            desgloseItems = desgloseRaw.filter(d => Number(d.distanciaKm || d.km || 0) > 0.05);
          }

          let svgContent = '';

          if (desgloseItems.length > 0) {
            // Extraer línea de resumen general (primera línea de la descripción)
            const primeraLinea = desc.split('\n')[0] || desc;
            let lineaResumenFinal = primeraLinea;
            if (lineaResumenFinal.includes('00:00:00') || lineaResumenFinal.includes('0h 00m')) {
              let totalRealSecs = 0;
              if (infoViaje?.desglose_actividades) {
                try {
                  const actsArr = typeof infoViaje.desglose_actividades === 'string' ? JSON.parse(infoViaje.desglose_actividades) : infoViaje.desglose_actividades;
                  if (Array.isArray(actsArr)) {
                    totalRealSecs = actsArr.reduce((acc, a) => acc + (Number(a.duracionSegundos) || 0), 0);
                  }
                } catch (e) {}
              }
              if (totalRealSecs === 0 && infoViaje?.total_segundos_caminando) {
                const walkS = Number(infoViaje.total_segundos_caminando || 0);
                const nonWalkS = desgloseItems.filter(d => d.tipo !== 'walking').reduce((acc, d) => acc + (Number(d.duracionSegundos) || 0), 0);
                totalRealSecs = walkS + nonWalkS;
              }
              if (totalRealSecs === 0 && infoViaje?.descripcion) {
                const mHms = infoViaje.descripcion.match(/(\d{1,2}):(\d{2}):(\d{2})/);
                if (mHms) totalRealSecs = Number(mHms[1]) * 3600 + Number(mHms[2]) * 60 + Number(mHms[3]);
              }
              if (totalRealSecs > 0) {
                const h = Math.floor(totalRealSecs / 3600);
                const m = Math.floor((totalRealSecs % 3600) / 60);
                const s = totalRealSecs % 60;
                const durHms = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
                const durHm = `${h}h ${String(m).padStart(2, '0')}m`;
                lineaResumenFinal = lineaResumenFinal
                  .replace(/00:00:00\s*(?:\[0h 00m\]|\(0h 00m\))?/gi, `${durHms} [${durHm}]`)
                  .replace(/\[0h 00m\]|\(0h 00m\)/gi, `[${durHm}]`);
              }
            }

            const descSummaryY = sepY + 45;
            const subheaderY = descSummaryY + 65;
            const cardsStartY = subheaderY + 40;

            const ICONS_MAP = {
              walking: { emoji: '🚶', label: 'A pie', sub: 'Pasos en ruta' },
              driving: { emoji: '🚗', label: 'En coche', sub: 'Trayecto en ruta' },
              bus: { emoji: '🚌', label: 'En autobús', sub: 'Transporte público' },
              cycling: { emoji: '🚲', label: 'En bicicleta', sub: 'Pedaleo' },
              boat: { emoji: '⛴️', label: 'En barco', sub: 'Navegación' },
              train: { emoji: '🚆', label: 'En tren', sub: 'Vía férrea' },
              plane: { emoji: '✈️', label: 'En avión', sub: 'Vuelo' }
            };

            const numCards = Math.min(desgloseItems.length, 5);
            const cardW = numCards >= 5 ? 230 : (numCards === 4 ? 260 : (numCards === 3 ? 320 : 380));
            const cardH = 170;
            const gap = numCards >= 5 ? 18 : 24;
            const totalCardsW = (numCards * cardW) + ((numCards - 1) * gap);
            const startCardX = Math.round((1920 - totalCardsW) / 2);

            const cardsSvg = desgloseItems.slice(0, numCards).map((item, idx) => {
              const tipoKey = (item.tipo || item.id || '').toLowerCase();
              const meta = ICONS_MAP[tipoKey] || { emoji: item.emoji || '🛣️', label: item.nombre || tipoKey, sub: 'Recorrido' };
              const km = Number(item.distanciaKm || item.km || 0).toFixed(2);
              const xPos = startCardX + (idx * (cardW + gap));
              const centerX = xPos + Math.round(cardW / 2);
              const isWalking = (tipoKey === 'walking' || meta.label === 'A pie' || (item.nombre && item.nombre.toLowerCase().includes('pie')));

              // Duración específica de esta modalidad de transporte
              let durTxt = item.duracionTexto || '';
              if (!durTxt && item.duracionSegundos) {
                const dh = Math.floor(item.duracionSegundos / 3600);
                const dm = Math.floor((item.duracionSegundos % 3600) / 60);
                durTxt = dh > 0 ? `${dh}h ${dm}m` : `${Math.max(1, dm)} min`;
              }
              if (!durTxt) {
                if (isWalking && infoViaje?.total_segundos_caminando) {
                  const s = Number(infoViaje.total_segundos_caminando);
                  const dh = Math.floor(s / 3600);
                  const dm = Math.floor((s % 3600) / 60);
                  durTxt = dh > 0 ? `${dh}h ${dm}m` : `${Math.max(1, dm)} min`;
                } else if (!isWalking && item.distanciaKm) {
                  const v = tipoKey === 'bus' ? 25 : (tipoKey === 'driving' ? 50 : 30);
                  const s = Math.round((Number(item.distanciaKm) / v) * 3600);
                  const dh = Math.floor(s / 3600);
                  const dm = Math.floor((s % 3600) / 60);
                  durTxt = dh > 0 ? `${dh}h ${dm}m` : `${Math.max(1, dm)} min`;
                }
              }

              // Pasos: ÚNICA Y EXCLUSIVAMENTE si es a pie (nunca en vehículos)
              const pasos = isWalking
                ? (item.pasos || (infoViaje?.total_pasos_caminando || infoViaje?.totalPasosCaminando || 0))
                : 0;

              return `
                <g>
                  <rect x="${xPos}" y="${cardsStartY}" width="${cardW}" height="${cardH}" rx="12" fill="#ffffff" stroke="#d5c19d" stroke-width="1.8"/>
                  <text x="${centerX}" y="${cardsStartY + 42}" font-size="30" text-anchor="middle">${meta.emoji}</text>
                  <text x="${centerX}" y="${cardsStartY + 74}" fill="#2b1810" font-family="Cinzel, Georgia, serif" font-size="22" font-weight="bold" text-anchor="middle">${km} km</text>
                  <text x="${centerX}" y="${cardsStartY + 100}" fill="#b45309" font-family="'Segoe UI', Roboto, sans-serif" font-size="15" font-weight="bold" text-anchor="middle">⏱️ ${escapeXml(durTxt || 'En marcha')}</text>
                  <text x="${centerX}" y="${cardsStartY + 125}" fill="#7a5a3a" font-family="Georgia, serif" font-size="14" text-anchor="middle">${escapeXml(meta.label)}</text>
                  ${(isWalking && pasos > 0)
                    ? `<text x="${centerX}" y="${cardsStartY + 149}" fill="#15803d" font-family="Georgia, serif" font-size="14" font-weight="bold" text-anchor="middle">👣 ${Number(pasos).toLocaleString('es-ES')} pasos</text>`
                    : `<text x="${centerX}" y="${cardsStartY + 149}" fill="#888888" font-family="Georgia, serif" font-size="13" text-anchor="middle">${escapeXml(meta.sub)}</text>`
                  }
                </g>
              `;
            }).join('\n');

            const footY = cardsStartY + cardH + 45;

            svgContent = `
              <svg width="1920" height="1080" xmlns="http://www.w3.org/2000/svg">
                <rect width="1920" height="1080" fill="#18120e"/>
                <rect x="200" y="110" width="1520" height="860" rx="16" fill="#faf4e8" stroke="#d5c19d" stroke-width="2.5"/>

                <g>
                  ${lineasTit.map((lt, idx) => `<text x="960" y="${startYTit + (idx * lineGapTit)}" fill="#2b1810" font-family="Cinzel, Georgia, serif" font-size="${fontSizeTit}" font-weight="bold" text-anchor="middle" letter-spacing="1">${escapeXml(lt)}</text>`).join('\n')}
                </g>
                <line x1="460" y1="${sepY}" x2="1460" y2="${sepY}" stroke="#bfa15f" stroke-width="2"/>

                <text x="960" y="${descSummaryY}" fill="#3d2a1b" font-family="Georgia, serif" font-size="23" text-anchor="middle">${escapeXml(lineaResumenFinal)}</text>

                <text x="960" y="${subheaderY}" fill="#8b6534" font-family="Cinzel, Georgia, serif" font-size="18" font-weight="bold" text-anchor="middle" letter-spacing="2">DESGLOSE POR MODALIDAD DE TRANSPORTE</text>

                <g>
                  ${cardsSvg}
                </g>

                <text x="960" y="${footY}" fill="#665544" font-family="Georgia, serif" font-style="italic" font-size="16" text-anchor="middle">* Los pasos corresponden exclusivamente a las actividades realizadas a pie</text>
              </svg>
            `;
          } else {
            // Modo estándar para cartas de texto libre
            const lineas = partirTextoEnLineas(desc, 65);
            const descStartY = sepY + 45;
            svgContent = `
              <svg width="1920" height="1080" xmlns="http://www.w3.org/2000/svg">
                <rect width="1920" height="1080" fill="#18120e"/>
                <rect x="260" y="140" width="1400" height="800" rx="12" fill="#faf4e8" stroke="#d5c19d" stroke-width="2"/>
                <g>
                  ${lineasTit.map((lt, idx) => `<text x="960" y="${startYTit + (idx * lineGapTit)}" fill="#2b1810" font-family="Cinzel, Georgia, serif" font-size="${fontSizeTit}" font-weight="bold" text-anchor="middle">${escapeXml(lt)}</text>`).join('\n')}
                </g>
                <line x1="560" y1="${sepY}" x2="1360" y2="${sepY}" stroke="#bfa15f" stroke-width="2"/>
                <g>
                  ${lineas.map((l, idx) => `<text x="960" y="${descStartY + (idx * 34)}" fill="#3d2a1b" font-family="Georgia, serif" font-size="22" text-anchor="middle">${escapeXml(l)}</text>`).join('\n')}
                </g>
              </svg>
            `;
          }

          const svgCarta = Buffer.from(svgContent);
          const cartaImg = path.join(tmpDir, `carta_modern_${globalIdx}.jpg`);
          await sharp(svgCarta).jpeg({ quality: 90 }).toFile(cartaImg);

          await runFFmpeg([
            '-y',
            '-loop', '1', '-t', String(dur), '-i', cartaImg,
            '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo',
            '-c:v', 'libx264', '-preset', 'ultrafast', '-r', '30', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-ar', '44100', '-ac', '2',
            segPath
          ]);

          segmentosGenerados.push({ index: globalIdx, path: segPath, esc, tieneAudioPropio: false });
          return;
        }

      }));
    }

    segmentosGenerados.sort((a, b) => a.index - b.index);

    if (segmentosGenerados.length === 0) {
      throw new Error('No se pudo codificar ningún segmento multimedia.');
    }

    console.log(`🎬 [PeliculaServer] ${segmentosGenerados.length} segmentos codificados con éxito.`);

    // 4. Ensamblar escenas con transiciones cinemáticas (Paso de página en álbum vintage)
    const peliculaConcatenada = path.join(tmpDir, 'pelicula_concatenada.mp4');
    await ensamblarPeliculaConTransiciones(segmentosGenerados, tmpDir, esVintage, peliculaConcatenada);

    // 5. Destino final en la carpeta del viaje
    const carpetaViaje = path.join(UPLOADS_DIR, String(viajeId));
    if (!fs.existsSync(carpetaViaje)) fs.mkdirSync(carpetaViaje, { recursive: true });

    const nombreFinal = `pelicula_viaje_${viajeId}_${Date.now()}.mp4`;
    const rutaPeliculaFinal = path.join(carpetaViaje, nombreFinal);

    // 6. Mezclar música de fondo con soporte multi-itinerario y ducking profesional sidechain
    if (configuracion.incluirAudio !== false) {
      console.log(`🎵 [PeliculaServer] Analizando pistas de música y ducking inteligente...`);
      try {
        let tActual = 0;
        for (const seg of segmentosGenerados) {
          seg.startTime = tActual;
          const dur = await obtenerDuracionAudio(seg.path);
          seg.duration = dur > 0 ? dur : 3.5;
          seg.endTime = seg.startTime + seg.duration;
          tActual = seg.endTime;
        }

        const duracionTotal = tActual;
        console.log(`⏱️ [PeliculaServer] Duración total del montaje: ${duracionTotal.toFixed(2)}s`);

        // Resolver música del viaje o de itinerarios
        const localAudioViajeGeneral = resolverRutaLocal(audioViajeUrl);

        for (const seg of segmentosGenerados) {
          let rutaAudioSeg = null;
          const itinId = seg.esc?.itinerarioId;
          if (itinId && itinerariosAudio && itinerariosAudio[itinId]) {
            const resItin = resolverRutaLocal(itinerariosAudio[itinId]);
            if (resItin && fs.existsSync(resItin)) {
              rutaAudioSeg = resItin;
            }
          }
          if (!rutaAudioSeg && localAudioViajeGeneral && fs.existsSync(localAudioViajeGeneral)) {
            rutaAudioSeg = localAudioViajeGeneral;
          }
          seg.audioPath = rutaAudioSeg;
        }

        const hayMusica = segmentosGenerados.some(s => !!s.audioPath);

        if (hayMusica) {
          // Agrupar en bloques de itinerario
          const bloquesMusica = [];
          let bloqueActual = null;

          for (const seg of segmentosGenerados) {
            const itinId = seg.esc?.itinerarioId;
            const claveItin = itinId ? `itin_${itinId}` : (seg.esc?.esIntro3D ? 'intro' : (seg.esc?.esOutro3D ? 'outro' : 'general'));

            if (!bloqueActual) {
              bloqueActual = {
                clave: claveItin,
                audioPath: seg.audioPath,
                startTime: seg.startTime,
                endTime: seg.endTime
              };
            } else {
              if (bloqueActual.clave === claveItin && bloqueActual.audioPath === seg.audioPath) {
                bloqueActual.endTime = seg.endTime;
              } else {
                bloquesMusica.push(bloqueActual);
                bloqueActual = {
                  clave: claveItin,
                  audioPath: seg.audioPath,
                  startTime: seg.startTime,
                  endTime: seg.endTime
                };
              }
            }
          }
          if (bloqueActual) bloquesMusica.push(bloqueActual);

          let musicaCompletaWav = path.join(tmpDir, 'musica_timeline_completa.wav');

          if (bloquesMusica.length === 1) {
            const b = bloquesMusica[0];
            const durBloque = Math.max(0.1, b.endTime - b.startTime);
            if (!b.audioPath || !fs.existsSync(b.audioPath)) {
              await runFFmpeg([
                '-y',
                '-f', 'lavfi', '-t', String(durBloque), '-i', 'anullsrc=r=44100:cl=stereo',
                '-c:a', 'pcm_s16le',
                musicaCompletaWav
              ]);
            } else {
              const fadeDur = Math.min(2.5, Math.max(0.4, durBloque / 3));
              const fadeFilters = [
                `afade=t=in:st=0:d=${fadeDur.toFixed(2)}`,
                `afade=t=out:st=${Math.max(0, durBloque - fadeDur).toFixed(2)}:d=${fadeDur.toFixed(2)}`
              ].join(',');
              await runFFmpeg([
                '-y',
                '-stream_loop', '-1', '-i', b.audioPath,
                '-t', String(durBloque),
                '-af', fadeFilters,
                '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2',
                musicaCompletaWav
              ]);
            }
          } else {
            console.log(`🎵 [PeliculaServer] Mezclando ${bloquesMusica.length} bloques de itinerario con crossfade suave de 2.5s...`);
            const XFADE_DUR = 2.5;
            let currentAudioTrack = path.join(tmpDir, 'bloque_audio_000.wav');

            // Renderizar bloque 0 con fade in al inicio y extensión para el primer crossfade
            const durB0 = Math.max(0.1, bloquesMusica[0].endTime - bloquesMusica[0].startTime);
            const durGen0 = durB0 + XFADE_DUR;
            if (!bloquesMusica[0].audioPath || !fs.existsSync(bloquesMusica[0].audioPath)) {
              await runFFmpeg([
                '-y',
                '-f', 'lavfi', '-t', String(durGen0), '-i', 'anullsrc=r=44100:cl=stereo',
                '-c:a', 'pcm_s16le',
                currentAudioTrack
              ]);
            } else {
              await runFFmpeg([
                '-y',
                '-stream_loop', '-1', '-i', bloquesMusica[0].audioPath,
                '-t', String(durGen0),
                '-af', 'afade=t=in:st=0:d=2.0',
                '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2',
                currentAudioTrack
              ]);
            }

            for (let bIdx = 1; bIdx < bloquesMusica.length; bIdx++) {
              const b = bloquesMusica[bIdx];
              const esUltimo = bIdx === bloquesMusica.length - 1;
              const durBloque = Math.max(0.1, b.endTime - b.startTime);
              const durGen = esUltimo ? durBloque : (durBloque + XFADE_DUR);
              const nextBlockWav = path.join(tmpDir, `bloque_audio_${String(bIdx).padStart(3, '0')}.wav`);

              if (!b.audioPath || !fs.existsSync(b.audioPath)) {
                await runFFmpeg([
                  '-y',
                  '-f', 'lavfi', '-t', String(durGen), '-i', 'anullsrc=r=44100:cl=stereo',
                  '-c:a', 'pcm_s16le',
                  nextBlockWav
                ]);
              } else {
                const af = esUltimo ? `afade=t=out:st=${Math.max(0, durGen - 2.5).toFixed(2)}:d=2.5` : '';
                const argsAudio = ['-y', '-stream_loop', '-1', '-i', b.audioPath, '-t', String(durGen)];
                if (af) argsAudio.push('-af', af);
                argsAudio.push('-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2', nextBlockWav);
                await runFFmpeg(argsAudio);
              }

              // Aplicar acrossfade solapado: baja música del anterior y sube música del nuevo
              const mergedTrack = path.join(tmpDir, `merged_audio_${bIdx}.wav`);
              await runFFmpeg([
                '-y',
                '-i', currentAudioTrack,
                '-i', nextBlockWav,
                '-filter_complex', `acrossfade=d=${XFADE_DUR}:c1=tri:c2=tri`,
                '-c:a', 'pcm_s16le',
                mergedTrack
              ]);
              currentAudioTrack = mergedTrack;
            }

            musicaCompletaWav = currentAudioTrack;
          }

          // Ducking suave y profesional mediante sidechain compressor
          console.log(`🎚️ [PeliculaServer] Aplicando ducking dinámico sidechain con compresión inteligente...`);
          const filterComplex = '[0:a]asplit=2[speech_play][speech_sc];[1:a]volume=0.28[m_norm];[m_norm][speech_sc]sidechaincompress=threshold=0.015:ratio=7:attack=150:release=800[m_ducked];[speech_play][m_ducked]amix=inputs=2:duration=first:dropout_transition=2[aout]';

          const finalArgs = [
            '-y',
            '-i', peliculaConcatenada,
            '-i', musicaCompletaWav,
            '-filter_complex', filterComplex,
            '-map', '0:v',
            '-map', '[aout]'
          ];

          if (esWhatsapp) {
            // Optimizado para WhatsApp móvil: 720p H.264 ligero y compatible
            finalArgs.push(
              '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black',
              '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-maxrate', '1800k', '-bufsize', '2400k', '-pix_fmt', 'yuv420p',
              '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '128k',
              '-movflags', '+faststart',
              rutaPeliculaFinal
            );
          } else {
            // Alta fidelidad Full HD 1080p
            finalArgs.push(
              '-c:v', 'copy',
              '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '192k',
              '-movflags', '+faststart',
              rutaPeliculaFinal
            );
          }

          await runFFmpeg(finalArgs);
          console.log(`✅ [PeliculaServer] Banda sonora mezclada con éxito con ducking sidechain.`);

        } else {
          console.log('ℹ️ [PeliculaServer] Sin archivos de música válidos, conservando audios de los vídeos.');
          if (esWhatsapp) {
            await runFFmpeg([
              '-y', '-i', peliculaConcatenada,
              '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black',
              '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-maxrate', '1800k', '-bufsize', '2400k', '-pix_fmt', 'yuv420p',
              '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '128k',
              '-movflags', '+faststart',
              rutaPeliculaFinal
            ]);
          } else {
            await finalizarMp4ConFaststart(peliculaConcatenada, rutaPeliculaFinal);
          }
        }
      } catch (errMusic) {
        console.warn('⚠️ [PeliculaServer] Error en mezcla de música:', errMusic.message);
        await finalizarMp4ConFaststart(peliculaConcatenada, rutaPeliculaFinal);
      }
    } else {
      console.log('ℹ️ [PeliculaServer] Música desactivada en la configuración de exportación.');
      if (esWhatsapp) {
        await runFFmpeg([
          '-y', '-i', peliculaConcatenada,
          '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black',
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-maxrate', '1800k', '-bufsize', '2400k', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '128k',
          '-movflags', '+faststart',
          rutaPeliculaFinal
        ]);
      } else {
        await finalizarMp4ConFaststart(peliculaConcatenada, rutaPeliculaFinal);
      }
    }

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    const statFinal = fs.statSync(rutaPeliculaFinal);
    console.log(`✅ [PeliculaServer] ¡Película generada con éxito en ${elapsed}s! Tamaño: ${(statFinal.size / 1024 / 1024).toFixed(2)} MB`);

    // Limpieza de archivos temporales
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (e) {}

    const urlRelativa = `/uploads/${viajeId}/${nombreFinal}`;
    return {
      success: true,
      url: urlRelativa,
      tamanoBytes: statFinal.size,
      tiempoGeneracionSegundos: parseFloat(elapsed)
    };

  } catch (error) {
    console.error('❌ [PeliculaServer] Error generando película:', error);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (e) {}
    throw error;
  }
}

/**
 * Ensambla los segmentos de vídeo aplicando transiciones suaves:
 * - En Álbum Vintage: Transición de paso de página de derecha a izquierda (smoothleft de 0.75s).
 * - En Modo Vídeo moderno: Fundido cruzado suave (fade de 0.5s).
 * - Intro 3D y Outro 3D: Fundido suave cinematográfico (fade).
 */
async function ensamblarPeliculaConTransiciones(segmentos, tmpDir, esVintage, outPath) {
  if (!segmentos || segmentos.length === 0) throw new Error('No hay segmentos para ensamblar.');
  if (segmentos.length === 1) {
    fs.copyFileSync(segmentos[0].path, outPath);
    return;
  }

  console.log(`🎬 [PeliculaServer] Ensamblando ${segmentos.length} escenas con transiciones cinemáticas (${esVintage ? 'Paso de página 3D suave (smoothleft)' : 'Fundido cruzado'})...`);

  for (const seg of segmentos) {
    const dur = await obtenerDuracionAudio(seg.path);
    seg.dur = dur > 0 ? dur : 3.5;
  }

  const BATCH_SIZE = 6;
  try {
    if (segmentos.length <= BATCH_SIZE) {
      await ejecutarXfadeLote(segmentos, tmpDir, esVintage, outPath);
    } else {
      let subReels = [];
      let i = 0;
      let reelIdx = 0;
      while (i < segmentos.length) {
        const chunk = segmentos.slice(i, i + BATCH_SIZE);
        const subOut = path.join(tmpDir, `subreel_${reelIdx}.mp4`);
        await ejecutarXfadeLote(chunk, tmpDir, esVintage, subOut);
        const subDur = await obtenerDuracionAudio(subOut);
        subReels.push({ path: subOut, dur: subDur, esc: chunk[chunk.length - 1].esc });
        reelIdx++;
        i += BATCH_SIZE;
      }

      if (subReels.length === 1) {
        fs.copyFileSync(subReels[0].path, outPath);
      } else if (subReels.length <= BATCH_SIZE) {
        await ejecutarXfadeLote(subReels, tmpDir, esVintage, outPath);
      } else {
        console.log(`🎬 [PeliculaServer] Concatenando ${subReels.length} subreels finales con demuxer directo...`);
        const concatReels = path.join(tmpDir, 'concat_subreels.txt');
        fs.writeFileSync(concatReels, subReels.map(s => `file '${s.path.replace(/\\/g, '/')}'`).join('\n'));
        await runFFmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', concatReels, '-c:v', 'copy', '-c:a', 'copy', '-movflags', '+faststart', outPath]);
      }
    }
    console.log(`✅ [PeliculaServer] Transiciones ensambladas con éxito.`);
  } catch (errXfade) {
    console.warn(`⚠️ [PeliculaServer] Fallback a concatenación directa por error en transiciones:`, errXfade.message);
    const concatFile = path.join(tmpDir, 'concat_list_fallback.txt');
    fs.writeFileSync(concatFile, segmentos.map(s => `file '${s.path.replace(/\\/g, '/')}'`).join('\n'));
    await runFFmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', concatFile, '-c:v', 'copy', '-c:a', 'copy', '-movflags', '+faststart', outPath]);
  }
}

async function ejecutarXfadeLote(clips, tmpDir, esVintage, outPath) {
  if (clips.length === 1) {
    fs.copyFileSync(clips[0].path, outPath);
    return;
  }

  const transDur = 0.75;
  const inputs = [];
  clips.forEach(c => { inputs.push('-i', c.path); });

  let filterV = '';
  let filterA = '';
  let prevV = '0:v';
  let prevA = '0:a';
  let curOffset = Math.max(0.1, clips[0].dur - transDur);

  for (let i = 1; i < clips.length; i++) {
    const nextV = i === clips.length - 1 ? 'vout' : `v${i}`;
    const nextA = i === clips.length - 1 ? 'aout' : `a${i}`;
    const esIntroOOutro = clips[i - 1].esc?.esIntro3D || clips[i].esc?.esOutro3D;
    const transTipo = esIntroOOutro ? 'fade' : (esVintage ? 'smoothleft' : 'fade');

    filterV += `[${prevV}][${i}:v]xfade=transition=${transTipo}:duration=${transDur}:offset=${curOffset.toFixed(2)}[${nextV}];`;
    filterA += `[${prevA}][${i}:a]acrossfade=d=${transDur}[${nextA}];`;
    prevV = nextV;
    prevA = nextA;
    if (i < clips.length - 1) {
      curOffset += Math.max(0.1, clips[i].dur - transDur);
    }
  }

  const filterComplex = filterV + filterA.slice(0, -1);
  await runFFmpeg([
    '-y',
    ...inputs,
    '-filter_complex', filterComplex,
    '-map', '[vout]',
    '-map', '[aout]',
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    outPath
  ]);
}

/**
 * Comprime un archivo de vídeo MP4 para adaptarlo a WhatsApp:
 * - Resolución: 720p H.264 compatible
 * - Bitrate controlado (~1100 kbps de vídeo + 96 kbps de audio)
 * - CRF 28 para máxima reducción de tamaño con nitidez en pantallas móviles
 */
async function comprimirPeliculaParaWhatsApp(inputPath, outputPath) {
  const args = [
    '-y',
    '-i', inputPath,
    '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '28',
    '-maxrate', '1100k',
    '-bufsize', '1500k',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-ar', '44100',
    '-ac', '2',
    '-b:a', '96k',
    '-movflags', '+faststart',
    outputPath
  ];
  await runFFmpeg(args);
  const st = fs.statSync(outputPath);
  return {
    tamanoBytes: st.size,
    tamanoMB: (st.size / 1024 / 1024).toFixed(2)
  };
}

module.exports = {
  generarPeliculaViaje,
  comprimirPeliculaParaWhatsApp,
  resolverRutaLocal
};

