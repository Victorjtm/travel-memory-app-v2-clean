import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { GpxAnimationService, GpxPoint } from './gpx-animation.service';
import { ActividadesItinerariosService } from './actividades-itinerarios.service';
import { GeocodificacionService, InfoUbicacionRuta } from './geocodificacion.service';
import { firstValueFrom } from 'rxjs';
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { environment } from '../../environments/environment';

export interface RouteVideoOptions {
  trackGpx: string;
  transportMode?: string;
  transportSegments?: any[];
  distanciaKm?: number;
  titulo?: string;
  duracionSegundos?: number;
  fps?: number;
  width?: number;
  height?: number;
  idParadaOrigen?: number;
  idParadaDestino?: number;
  /** Dirección completa del punto de inicio (calle, localidad, provincia) */
  origenDireccion?: string;
  /** Dirección completa del punto de destino (calle, localidad, provincia) */
  destinoDireccion?: string;
  /** Información estructurada de ubicación del punto de inicio (calle, pueblo, provincia) */
  origenInfo?: InfoUbicacionRuta;
  /** Información estructurada de ubicación del punto de destino (calle, pueblo, provincia) */
  destinoInfo?: InfoUbicacionRuta;
  /** Fecha del tramo en formato YYYY-MM-DD para el HUD */
  fecha?: string;
  horaSalida?: string;
  horaLlegada?: string;
  tipoMapa?: 'satelite' | 'calles';
  /** Kilómetros acumulados desde el inicio del viaje hasta el Punto A */
  distanciaInicioTramoKm?: number;
  /** Kilómetros totales de todo el viaje */
  distanciaTotalViajeKm?: number;
}

export interface ProgresoRenderizadoRuta {
  fase: 'preparando' | 'descargando_tiles' | 'renderizando' | 'codificando' | 'subiendo' | 'completado' | 'error';
  porcentaje: number;
  mensaje: string;
}

export interface PuntoClaveMapa {
  numero?: number;
  letra?: string;
  nombre: string;
  subtitulo?: string;
  lat: number;
  lng: number;
  subtexto?: string;
  color?: string;
}

@Injectable({
  providedIn: 'root'
})
export class RouteVideoGeneratorService {
  private tileCache = new Map<string, HTMLImageElement>();

  constructor(
    private http: HttpClient,
    private gpxService: GpxAnimationService,
    private actividadesService: ActividadesItinerariosService,
    private geocodificacionService: GeocodificacionService
  ) {}

  /**
   * Calcula la duración dinámica adaptativa según la distancia del subtramo:
   * Regla logística/logarítmica:
   * - Mínimo 4.5s para tramos cortos (< 500m) para apreciar el HUD y el movimiento del icono.
   * - Progresión suave para tramos medios (2 km -> ~7-8s).
   * - Tope de 12-14s para tramos largos para no aburrir al lector.
   */
  /**
   * Calcula la duración dinámica adaptativa según la distancia del subtramo:
   * - Tramos cortos (< 500m): ~4.5s - 5.0s para apreciar el HUD y el movimiento del icono.
   * - Tramos medios (2 km -> ~7-8s).
   * - Tramos largos (> 50 km, ej. cruceros marítimos de 103 km o vuelos): Speed Multiplier automático (x4 - x8),
   *   acotando la duración del clip a un intervalo ágil de 7.0s a 9.0s para evitar esperas excesivas.
   */
  calcularDuracionDinamica(distanciaKm: number): number {
    const dist = Math.max(0.05, distanciaKm || 0.1);
    if (dist > 50) {
      const dur = 5.0 + Math.min(2.0, Math.log10(dist / 50) * 1.5);
      return Math.round(dur * 10) / 10;
    }
    // Progresión ágil, rápida y dinámica para mayor velocidad del avatar:
    // - Tramos cortos (< 1 km): ~2.8s a 3.8s
    // - Tramos medios (2 a 5 km): ~4.8s a 5.9s
    // - Tramos largos (10 a 50 km): ~6.5s a 7.0s
    const dur = 2.8 + Math.min(4.2, Math.log2(Math.max(1, dist * 2.0)) * 1.05);
    return Math.round(dur * 10) / 10;
  }

  /**
   * Genera el vídeo MP4 de un subtramo GPX y lo sube al backend asociado a (origen, destino).
   * Devuelve la URL pública del vídeo generado.
   */
  async generarYSubirVideoSubtramo(
    actividadId: number,
    origen: number,
    destino: number,
    options: RouteVideoOptions,
    onProgress?: (p: ProgresoRenderizadoRuta) => void
  ): Promise<string> {
    try {
      onProgress?.({ fase: 'preparando', porcentaje: 5, mensaje: `Analizando subtramo #${origen} ➔ #${destino}...` });

      let points = this.gpxService.parseGpx(options.trackGpx);
      if (!points || points.length < 2) {
        throw new Error('El track GPX no contiene suficientes puntos');
      }
      if (options.transportSegments && options.transportSegments.length > 0) {
        points = this.gpxService.applyTransportSegments(points, options.transportSegments);
      }

      onProgress?.({ fase: 'descargando_tiles', porcentaje: 15, mensaje: 'Cargando cartografía base...' });
      const videoBlob = await this.renderizarVideoRuta(points, options, onProgress);

      const duracionSeg = options.duracionSegundos || this.calcularDuracionDinamica(options.distanciaKm || 0);
      const fps = options.fps || 30;

      onProgress?.({ fase: 'subiendo', porcentaje: 85, mensaje: 'Guardando vídeo de subtramo en servidor...' });
      const resp = await firstValueFrom(
        this.actividadesService.subirVideoSubtramo(actividadId, origen, destino, videoBlob, duracionSeg, fps)
      );

      onProgress?.({ fase: 'completado', porcentaje: 100, mensaje: '¡Vídeo de subtramo listo!' });
      return resp.url;
    } catch (err: any) {
      console.error(`❌ [RouteVideoGenerator] Error generando vídeo subtramo #${origen}->#${destino}:`, err);
      onProgress?.({ fase: 'error', porcentaje: 0, mensaje: err.message || 'Error generando vídeo' });
      throw err;
    }
  }

  /**
   * Genera el vídeo MP4 de un tramo GPX y lo sube al backend de forma transparente.
   * Devuelve la URL pública del vídeo generado.
   */
  async generarYSubirVideo(
    actividadId: number,
    options: RouteVideoOptions,
    onProgress?: (p: ProgresoRenderizadoRuta) => void
  ): Promise<string> {
    try {
      onProgress?.({ fase: 'preparando', porcentaje: 5, mensaje: 'Analizando recorrido GPX...' });

      let points = this.gpxService.parseGpx(options.trackGpx);
      if (!points || points.length < 2) {
        throw new Error('El track GPX no contiene suficientes puntos');
      }
      if (options.transportSegments && options.transportSegments.length > 0) {
        points = this.gpxService.applyTransportSegments(points, options.transportSegments);
      }

      onProgress?.({ fase: 'descargando_tiles', porcentaje: 15, mensaje: 'Cargando cartografía base...' });
      const videoBlob = await this.renderizarVideoRuta(points, options, onProgress);

      const duracionSeg = options.duracionSegundos || this.calcularDuracionDinamica(options.distanciaKm || 0);
      const fps = options.fps || 30;

      onProgress?.({ fase: 'subiendo', porcentaje: 85, mensaje: 'Guardando vídeo en servidor...' });
      const resp = await firstValueFrom(
        this.actividadesService.subirVideoSubtramo(
          actividadId,
          options.idParadaOrigen || 0,
          options.idParadaDestino || 1,
          videoBlob,
          duracionSeg,
          fps
        )
      );

      onProgress?.({ fase: 'completado', porcentaje: 100, mensaje: '¡Vídeo listo!' });
      return (resp as any).url;
    } catch (err: any) {
      console.error('❌ [RouteVideoGenerator] Error generando vídeo:', err);
      onProgress?.({ fase: 'error', porcentaje: 0, mensaje: err.message || 'Error generando vídeo' });
      throw err;
    }
  }

  /**
   * Densifica segmentos entre puntos GPS contiguos que tengan un salto anómalo
   * superior a maxGapMeters (p.ej. pérdidas de cobertura o tramos unificados sin puntos intermedios),
   * garantizando una interpolación geométrica y temporal suave y sin parones en el vídeo.
   */
  private densificarSaltosGps(points: GpxPoint[], maxGapMeters: number = 80): GpxPoint[] {
    if (!points || points.length < 2) return points;
    const result: GpxPoint[] = [points[0]];
    for (let i = 0; i < points.length - 1; i++) {
      const p1 = points[i];
      const p2 = points[i + 1];
      const dist = this.gpxService.getDistance(p1.lat, p1.lng, p2.lat, p2.lng);
      if (dist > maxGapMeters) {
        const steps = Math.ceil(dist / maxGapMeters);
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          const lat = p1.lat + (p2.lat - p1.lat) * t;
          const lng = p1.lng + (p2.lng - p1.lng) * t;
          const distAcum = (p1.distAcum || 0) + dist * t;
          result.push({
            lat,
            lng,
            ele: p1.ele != null && p2.ele != null ? p1.ele + (p2.ele - p1.ele) * t : p1.ele,
            distAcum,
            timeAcum: (p1.timeAcum || 0) + ((p2.timeAcum || 0) - (p1.timeAcum || 0)) * t,
            mode: p1.mode || p2.mode
          });
        }
      }
      result.push(p2);
    }
    return result;
  }

  /**
   * Renderiza los fotogramas del recorrido sobre Canvas y los codifica en MP4/WebM.
   */
  async renderizarVideoRuta(
    rawPoints: GpxPoint[],
    options: RouteVideoOptions,
    onProgress?: (p: ProgresoRenderizadoRuta) => void
  ): Promise<Blob> {
    let points = rawPoints;
    if (options.transportSegments && options.transportSegments.length > 0) {
      points = this.gpxService.applyTransportSegments(points, options.transportSegments);
    }
    // Densificar cualquier salto anómalo superior a 80m para interpolación fluida y sin teletransportes
    points = this.densificarSaltosGps(points, 80);

    // ✨ Recalcular distAcum estrictamente continuo y monotónico desde 0
    let distAcum = 0;
    points[0].distAcum = 0;
    for (let i = 1; i < points.length; i++) {
      const d = this.gpxService.getDistance(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng);
      distAcum += d;
      points[i].distAcum = distAcum;
    }

    // Resolución panorámica 2.22:1 optimizada para cubrir el pliego completo de ambas páginas del libro (1600x720)
    const width = options.width || 1600;
    const height = options.height || 720;
    const fps = options.fps || 30;
    const duracionSeg = options.duracionSegundos || this.calcularDuracionDinamica(options.distanciaKm || (distAcum / 1000));

    // 🛡️ REGLA CRÍTICA: El avatar DEBE llegar desde el punto A de inicio hasta el punto B de destino
    // y mantenerse firmemente allí descansando al 100% durante 1.4s para contemplar la llegada.
    const holdEndSeconds = 1.4;
    const holdFrames = Math.round(fps * holdEndSeconds);
    const travelFrames = Math.max(Math.round(fps * 2.5), Math.round(fps * duracionSeg));
    const totalFrames = travelFrames + holdFrames;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

    // 0. Asegurar información estructurada de Salida (Punto A) y Llegada (Punto B)
    let infoOrigen = options.origenInfo;
    let infoDestino = options.destinoInfo;

    if (!infoOrigen && points.length > 0) {
      if (options.origenDireccion) {
        infoOrigen = this.geocodificacionService.parsearDireccionTexto(options.origenDireccion);
      } else {
        try {
          infoOrigen = await this.geocodificacionService.obtenerInfoUbicacionPunto(points[0].lat, points[0].lng);
        } catch (e) {
          console.warn('⚠️ No se pudo geocodificar punto A:', e);
        }
      }
    }

    if (!infoDestino && points.length > 0) {
      const pUltimo = points[points.length - 1];
      if (options.destinoDireccion) {
        infoDestino = this.geocodificacionService.parsearDireccionTexto(options.destinoDireccion);
      } else {
        try {
          infoDestino = await this.geocodificacionService.obtenerInfoUbicacionPunto(pUltimo.lat, pUltimo.lng);
        } catch (e) {
          console.warn('⚠️ No se pudo geocodificar punto B:', e);
        }
      }
    }

    // 1. Calcular Bounding Box Geográfico
    let minLat = Infinity, maxLat = -Infinity;
    let minLng = Infinity, maxLng = -Infinity;
    for (const p of points) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
    }

    const centerLat = (minLat + maxLat) / 2;
    const centerLng = (minLng + maxLng) / 2;

    // Márgenes optimizados para móvil: reducimos el margen cartográfico vacío
    // para que la ruta y los puntos se vean más cercanos y destacados.
    const padX = 65;       // Espacio lateral compacto
    const padTop = 100;    // Espacio vertical superior para tarjeta de Salida/Llegada y HUD
    const padBottom = 65;  // Espacio vertical inferior
    const availW = width - 2 * padX;
    const availH = height - (padTop + padBottom);

    // Proyección Web Mercator EPSG:3857 estándar (isométrica, idéntica a Leaflet)
    const latLngToWorld = (lat: number, lng: number, z: number) => {
      const scale = 256 * Math.pow(2, z);
      const x = ((lng + 180) / 360) * scale;
      const safeLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
      const latRad = (safeLat * Math.PI) / 180;
      const y = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) * 0.5 * scale;
      return { x, y };
    };

    // Determinar nivel de zoom óptimo con mayor proximidad (zoom hasta 17 para máxima visibilidad en móvil)
    let bestZoom = 17;
    for (let z = 17; z >= 4; z--) {
      const pMin = latLngToWorld(minLat, minLng, z);
      const pMax = latLngToWorld(maxLat, maxLng, z);
      const spanW = Math.abs(pMax.x - pMin.x);
      const spanH = Math.abs(pMax.y - pMin.y);
      if (spanW <= availW && spanH <= availH) {
        bestZoom = z;
        break;
      }
    }

    const centerWorld = latLngToWorld(centerLat, centerLng, bestZoom);

    // Proyección de puntos GPS a coordenadas de píxeles del Canvas con compensación vertical
    const offsetYCentro = (padTop - padBottom) / 2;
    const proyectar = (lat: number, lng: number) => {
      const w = latLngToWorld(lat, lng, bestZoom);
      return {
        x: Math.round(width / 2 + (w.x - centerWorld.x)),
        y: Math.round((height / 2 + offsetYCentro) + (w.y - centerWorld.y))
      };
    };

    const canvasPoints = points.map(p => ({
      ...proyectar(p.lat, p.lng),
      time: p.time,
      ele: p.ele,
      mode: p.mode || p.hfMode || options.transportMode || 'driving',
      distAcum: p.distAcum
    }));

    // 2. Pre-cargar tiles cartográficos (Satélite o Callejero según configuración) centrados en la ruta
    await this.cargarTilesFondo(ctx, centerWorld, bestZoom, width, height, options.tipoMapa || 'satelite');

    // Guardar imagen de fondo estática para redibujado instantáneo de cada frame
    const fondoCanvas = document.createElement('canvas');
    fondoCanvas.width = width;
    fondoCanvas.height = height;
    const fondoCtx = fondoCanvas.getContext('2d')!;
    fondoCtx.drawImage(canvas, 0, 0);

    const transportIcon = this.obtenerIconoTransporte(options.transportMode || 'driving');
    const colorRuta = this.obtenerColorTransporte(options.transportMode || 'driving');

    // 3. Comprobar si podemos usar WebCodecs + mp4-muxer (Hiper rápido en Chrome/Edge)
    if (typeof (window as any).VideoEncoder === 'function') {
      return await this.codificarConWebCodecs(
        canvas,
        ctx,
        fondoCanvas,
        canvasPoints,
        travelFrames,
        totalFrames,
        fps,
        width,
        height,
        colorRuta,
        transportIcon,
        options,
        infoOrigen,
        infoDestino,
        onProgress
      );
    } else {
      // Fallback estándar con MediaRecorder
      return await this.codificarConMediaRecorder(
        canvas,
        ctx,
        fondoCanvas,
        canvasPoints,
        travelFrames,
        totalFrames,
        fps,
        width,
        height,
        colorRuta,
        transportIcon,
        options,
        infoOrigen,
        infoDestino,
        onProgress
      );
    }
  }

  /**
   * Codificación ultra rápida a MP4 mediante WebCodecs API + mp4-muxer.
   */
  private async codificarConWebCodecs(
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    fondoCanvas: HTMLCanvasElement,
    points: Array<{ x: number; y: number; mode?: string; distAcum?: number }>,
    travelFrames: number,
    totalFrames: number,
    fps: number,
    width: number,
    height: number,
    colorRuta: string,
    transportIcon: string,
    options: RouteVideoOptions,
    infoOrigen?: InfoUbicacionRuta,
    infoDestino?: InfoUbicacionRuta,
    onProgress?: (p: ProgresoRenderizadoRuta) => void
  ): Promise<Blob> {
    const muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: {
        codec: 'avc',
        width: width,
        height: height
      },
      fastStart: 'in-memory'
    });

    const encoder = new (window as any).VideoEncoder({
      output: (chunk: any, meta: any) => muxer.addVideoChunk(chunk, meta),
      error: (e: any) => console.error('❌ [WebCodecs] Error:', e)
    });

    encoder.configure({
      codec: 'avc1.42001f', // H.264 Baseline Profile level 3.1
      width: width,
      height: height,
      bitrate: 900_000, // ⚡ Ultra-compresión optimizada (900 kbps) para mapa vectorial estático
      bitrateMode: 'variable',
      framerate: fps
    });

    const frameDurationMicros = Math.round(1_000_000 / fps);

    for (let frame = 0; frame < totalFrames; frame++) {
      // De 0 a travelFrames - 1: progreso de 0 a 1.0. A partir de travelFrames: se mantiene en 1.0 (en destino B)
      const progress = frame < travelFrames
        ? frame / Math.max(1, travelFrames - 1)
        : 1.0;

      // Dibujar fotograma completo
      this.dibujarFotograma(
        ctx,
        fondoCanvas,
        points,
        progress,
        width,
        height,
        colorRuta,
        transportIcon,
        options,
        infoOrigen,
        infoDestino
      );

      // Crear VideoFrame nativo desde canvas
      const videoFrame = new (window as any).VideoFrame(canvas, {
        timestamp: frame * frameDurationMicros
      });

      const keyFrame = frame % 30 === 0;
      encoder.encode(videoFrame, { keyFrame });
      videoFrame.close();

      if (frame % 15 === 0) {
        const pct = 25 + Math.round((frame / totalFrames) * 55);
        onProgress?.({
          fase: 'renderizando',
          porcentaje: pct,
          mensaje: `Generando animación 60fps (${Math.round((frame / totalFrames) * 100)}%)...`
        });
      }
    }

    await encoder.flush();
    muxer.finalize();

    const buffer = muxer.target.buffer;
    return new Blob([buffer], { type: 'video/mp4' });
  }

  /**
   * Fallback con MediaRecorder para navegadores sin WebCodecs.
   */
  private async codificarConMediaRecorder(
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    fondoCanvas: HTMLCanvasElement,
    points: Array<{ x: number; y: number; mode?: string; distAcum?: number }>,
    travelFrames: number,
    totalFrames: number,
    fps: number,
    width: number,
    height: number,
    colorRuta: string,
    transportIcon: string,
    options: RouteVideoOptions,
    infoOrigen?: InfoUbicacionRuta,
    infoDestino?: InfoUbicacionRuta,
    onProgress?: (p: ProgresoRenderizadoRuta) => void
  ): Promise<Blob> {
    const stream = (canvas as any).captureStream ? (canvas as any).captureStream(0) : canvas.captureStream(fps);
    const videoTrack = stream.getVideoTracks()[0];
    const mimeType = MediaRecorder.isTypeSupported('video/mp4')
      ? 'video/mp4'
      : MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';

    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1_200_000 });
    const chunks: Blob[] = [];

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    return new Promise((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
      recorder.onerror = (e) => reject(e);

      recorder.start();

      let frame = 0;
      const frameInterval = 1000 / fps;

      const renderStep = () => {
        if (frame >= totalFrames) {
          setTimeout(() => {
            try {
              recorder.stop();
            } catch {
              resolve(new Blob(chunks, { type: mimeType }));
            }
          }, 150);
          return;
        }

        const progress = frame < travelFrames
          ? frame / Math.max(1, travelFrames - 1)
          : 1.0;
        this.dibujarFotograma(
          ctx,
          fondoCanvas,
          points,
          progress,
          width,
          height,
          colorRuta,
          transportIcon,
          options,
          infoOrigen,
          infoDestino
        );

        if (videoTrack && (videoTrack as any).requestFrame) {
          (videoTrack as any).requestFrame();
        }

        frame++;
        if (frame % 15 === 0) {
          const pct = 25 + Math.round((frame / totalFrames) * 55);
          onProgress?.({
            fase: 'renderizando',
            porcentaje: pct,
            mensaje: `Generando vídeo (${Math.round((frame / totalFrames) * 100)}%)...`
          });
        }

        setTimeout(renderStep, frameInterval);
      };

      renderStep();
    });
  }

  /**
   * Dibuja un fotograma completo: fondo cartográfico nativo, trazado sutil,
   * ruta animada con halo, marcadores de parada con números, vehículo emoji móvil y HUD vintage.
   */
  private dibujarFotograma(
    ctx: CanvasRenderingContext2D,
    fondoCanvas: HTMLCanvasElement,
    points: Array<{ x: number; y: number; mode?: string; distAcum?: number; time?: Date | number }>,
    progress: number,
    width: number,
    height: number,
    colorRuta: string,
    transportIcon: string,
    options: RouteVideoOptions,
    infoOrigen?: InfoUbicacionRuta,
    infoDestino?: InfoUbicacionRuta
  ): void {
    // 1. Fondo de mapa renderizado
    ctx.drawImage(fondoCanvas, 0, 0);

    // 2. Ruta completa punteada sutil (estilo mapa de ruta antiguo)
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(74, 55, 35, 0.40)';
    ctx.lineWidth = 7;
    ctx.setLineDash([10, 12]);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    points.forEach((p, idx) => {
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // 3. Trazado animado hasta el progreso actual
    const hasDistAcum = points.length > 1 &&
      points[points.length - 1].distAcum != null &&
      (points[points.length - 1].distAcum as number) > 0;

    let targetIdx: number;
    let remainder: number;

    if (hasDistAcum) {
      const startDist = (points[0].distAcum as number) || 0;
      const endDist = points[points.length - 1].distAcum as number;
      const totalDist = Math.max(1, endDist - startDist);
      const safeProgress = Math.max(0, Math.min(1, progress));
      const targetDist = startDist + safeProgress * totalDist;

      let lo = 0, hi = points.length - 2;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if ((points[mid].distAcum as number) <= targetDist) lo = mid;
        else hi = mid - 1;
      }
      targetIdx = lo;

      const d0 = points[lo].distAcum as number;
      const d1 = (points[lo + 1]?.distAcum as number) ?? d0;
      const segLen = d1 - d0;
      remainder = segLen > 0 ? Math.max(0, Math.min(1, (targetDist - d0) / segLen)) : 0;
    } else {
      const safeProgress = Math.max(0, Math.min(1, progress));
      const targetIdxFloat = safeProgress * (points.length - 1);
      targetIdx = Math.floor(targetIdxFloat);
      remainder = targetIdxFloat - targetIdx;
    }

    const currentPoints = points.slice(0, targetIdx + 1);
    let currentPos = points[0];

    if (targetIdx < points.length - 1) {
      const p1 = points[targetIdx];
      const p2 = points[targetIdx + 1];
      currentPos = {
        x: p1.x + (p2.x - p1.x) * remainder,
        y: p1.y + (p2.y - p1.y) * remainder,
        mode: p1.mode,
        distAcum: p1.distAcum
      };
      currentPoints.push(currentPos);
    } else if (points.length > 0) {
      currentPos = points[points.length - 1];
    }

    // Modo de transporte e icono dinámicos para este fotograma exacto
    const currentPt = points[Math.min(targetIdx, points.length - 1)];
    const activeMode = currentPt?.mode || options.transportMode || 'driving';
    const activeIcon = this.obtenerIconoTransporte(activeMode);
    const activeColor = this.obtenerColorTransporte(activeMode);

    if (currentPoints.length > 1) {
      // Halo exterior brillante de contraste (más grueso para máxima legibilidad en pantallas de móvil)
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.98)';
      ctx.lineWidth = 22;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      currentPoints.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();

      // Línea viva de color de la ruta segmentada por modo de transporte (grosor 15px de alto impacto)
      let segStartIdx = 0;
      let segMode = currentPoints[0].mode || activeMode;
      for (let i = 1; i < currentPoints.length; i++) {
        const ptMode = currentPoints[i].mode || activeMode;
        if (ptMode !== segMode) {
          ctx.beginPath();
          ctx.strokeStyle = this.obtenerColorTransporte(segMode);
          ctx.lineWidth = 15;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          for (let j = segStartIdx; j <= i; j++) {
            if (j === segStartIdx) ctx.moveTo(currentPoints[j].x, currentPoints[j].y);
            else ctx.lineTo(currentPoints[j].x, currentPoints[j].y);
          }
          ctx.stroke();

          segStartIdx = i;
          segMode = ptMode;
        }
      }
      ctx.beginPath();
      ctx.strokeStyle = this.obtenerColorTransporte(segMode);
      ctx.lineWidth = 15;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let j = segStartIdx; j < currentPoints.length; j++) {
        if (j === segStartIdx) ctx.moveTo(currentPoints[j].x, currentPoints[j].y);
        else ctx.lineTo(currentPoints[j].x, currentPoints[j].y);
      }
      ctx.stroke();
    }

    // ── Helper: dibuja una tarjeta de dirección destacada y perfectamente encuadrada sobre el canvas ──
    const dibujarTarjetaPunto = (
      cx: number, cy: number,
      tipo: 'origen' | 'destino',
      info?: InfoUbicacionRuta | null,
      direccionPlana?: string,
      colorTema: string = '#15803d',
      radioMarcador: number = 32,
      forzarAbajo: boolean = false
    ) => {
      const datos: InfoUbicacionRuta = info && (info.linea1 || info.nombreCompleto)
        ? info
        : this.geocodificacionService.parsearDireccionTexto(direccionPlana || '');

      let linea1 = datos?.linea1 || datos?.nombreCompleto || '';
      let linea2 = datos?.linea2 || '';

      // Si linea1 contiene solo coordenadas numéricas, sustituir por descripción limpia
      if (/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(linea1.trim()) || !linea1) {
        linea1 = tipo === 'origen' ? 'Inicio del trayecto' : 'Destino del trayecto';
        linea2 = '';
      }

      const hora = tipo === 'origen' ? options.horaSalida : options.horaLlegada;
      const horaStr = hora ? ` - ${hora} h` : '';
      const badgeTexto = tipo === 'origen'
        ? `🟢 PUNTO A - SALIDA${horaStr}`
        : `※ PUNTO B - LLEGADA${horaStr}`;

      ctx.save();
      // Tipografía de alta escala optimizada para pantallas pequeñas de smartphones
      ctx.font = 'bold 15px sans-serif';
      const badgeW = ctx.measureText(badgeTexto).width + 28;

      ctx.font = 'bold 24px sans-serif';
      const l1W = ctx.measureText(linea1).width;

      ctx.font = '600 18.5px sans-serif';
      const l2W = linea2 ? ctx.measureText(linea2).width : 0;

      const contentW = Math.max(badgeW, l1W, l2W);
      const cardW = Math.max(340, Math.min(540, contentW + 48));
      const cardH = linea2 ? 112 : 84;

      // Determinación de posición vertical:
      let colocarArriba = !forzarAbajo;
      let by = cy - radioMarcador - 16 - cardH;

      // Si se saldría por arriba del marco o colisionaría con el HUD superior izquierdo:
      const solapaHUD = cx < 490 && by < 135;
      if (forzarAbajo || by < 16 || solapaHUD) {
        by = cy + radioMarcador + 16;
        colocarArriba = false;
      }

      // Asegurar que no se sale por el borde inferior
      if (by + cardH > height - 12) {
        by = Math.max(12, height - cardH - 12);
      }

      // Encuadre horizontal dentro del canvas
      let bx = cx - cardW / 2;
      bx = Math.max(16, Math.min(width - cardW - 16, bx));

      // Sombra flotante tipo tarjeta moderna de alto contraste
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 8;

      // Fondo de la tarjeta (blanco cálido satinado)
      ctx.beginPath();
      ctx.roundRect(bx, by, cardW, cardH, 12);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.99)';
      ctx.fill();

      // Borde temático distintivo grueso (verde salida / rojo llegada)
      ctx.lineWidth = 4;
      ctx.strokeStyle = colorTema;
      ctx.stroke();

      // Triángulo puntero hacia el centro del marcador
      ctx.beginPath();
      const tSize = 12;
      const tApexX = Math.max(bx + 28, Math.min(bx + cardW - 28, cx));

      if (colocarArriba) {
        ctx.moveTo(tApexX - tSize, by + cardH);
        ctx.lineTo(tApexX + tSize, by + cardH);
        ctx.lineTo(tApexX, by + cardH + tSize);
      } else {
        ctx.moveTo(tApexX - tSize, by);
        ctx.lineTo(tApexX + tSize, by);
        ctx.lineTo(tApexX, by - tSize);
      }
      ctx.fillStyle = 'rgba(255, 255, 255, 0.99)';
      ctx.fill();
      ctx.stroke();

      ctx.restore();
      ctx.save();

      // 1. Badge cabecera (Pill coloreado grande)
      const badgeX = bx + 16;
      const badgeY = by + 10;
      const badgeH = 26;
      ctx.beginPath();
      ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 7);
      ctx.fillStyle = colorTema;
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 13.5px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeTexto, badgeX + badgeW / 2, badgeY + badgeH / 2 + 0.5);

      // 2. Línea 1: Dirección / Calle o PDI (negrita, alto contraste, 23px)
      const textX = bx + 16;
      const maxTextW = cardW - 32;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 23px sans-serif';

      let l1Cortada = linea1;
      while (ctx.measureText(l1Cortada).width > maxTextW && l1Cortada.length > 4) {
        l1Cortada = l1Cortada.slice(0, -2) + '…';
      }
      ctx.fillText(l1Cortada, textX, by + 52);

      // 3. Línea 2: Pueblo y Provincia (gris pizarra semi-bold, 18px)
      if (linea2) {
        ctx.fillStyle = '#475569';
        ctx.font = '600 18px sans-serif';
        let l2Cortada = linea2;
        while (ctx.measureText(l2Cortada).width > maxTextW && l2Cortada.length > 4) {
          l2Cortada = l2Cortada.slice(0, -2) + '…';
        }
        ctx.fillText(l2Cortada, textX, by + 86);
      }

      ctx.restore();
    };

    // 4. Marcador de Inicio (Parada de Origen: Verde Esmeralda con halo)
    const pInicio = points[0];
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 5;
    // Disco blanco exterior (32px radio)
    ctx.beginPath();
    ctx.arc(pInicio.x, pInicio.y, 32, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.25)';
    ctx.stroke();
    // Círculo interior verde
    ctx.beginPath();
    ctx.arc(pInicio.x, pInicio.y, 24, 0, Math.PI * 2);
    ctx.fillStyle = '#15803d';
    ctx.fill();
    ctx.restore();
    // Letra A identificadora grande
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('A', pInicio.x, pInicio.y + 0.5);
    ctx.restore();

    // 5. Marcador de Fin (Punto B: Rojo Carmesí)
    const pFin = points[points.length - 1];
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 5;
    // Disco blanco exterior
    ctx.beginPath();
    ctx.arc(pFin.x, pFin.y, 32, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.25)';
    ctx.stroke();
    // Círculo interior rojo
    ctx.beginPath();
    ctx.arc(pFin.x, pFin.y, 24, 0, Math.PI * 2);
    ctx.fillStyle = '#dc2626';
    ctx.fill();
    ctx.restore();
    // Letra B identificadora grande
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('B', pFin.x, pFin.y + 0.5);
    ctx.restore();

    // Proximidad geométrica entre Punto A y Punto B
    const puntosMuyCercanos = Math.abs(pInicio.x - pFin.x) < 320 && Math.abs(pInicio.y - pFin.y) < 180;

    // Renderizado de las tarjetas destacadas sobre el Punto A y el Punto B
    dibujarTarjetaPunto(
      pInicio.x, pInicio.y,
      'origen',
      infoOrigen,
      options.origenDireccion,
      '#15803d',
      32,
      false
    );

    dibujarTarjetaPunto(
      pFin.x, pFin.y,
      'destino',
      infoDestino,
      options.destinoDireccion,
      '#dc2626',
      32,
      puntosMuyCercanos
    );

    // 6. Vehículo móvil con pulso y sombra 3D (escala aumentada para pantallas de móvil)
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.50)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 7;

    // Pulso exterior animado
    const pulsePct = (progress * 12) % 1;
    const pulseR = 44 + pulsePct * 20;
    ctx.beginPath();
    ctx.arc(currentPos.x, currentPos.y, pulseR, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(${activeColor.startsWith('#') ? this.hexToRgb(activeColor) : '220,38,38'}, ${0.5 * (1 - pulsePct)})`;
    ctx.lineWidth = 4;
    ctx.stroke();

    // Disco circular blanco con borde de color dinámico del modo actual
    ctx.beginPath();
    ctx.arc(currentPos.x, currentPos.y, 42, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = activeColor;
    ctx.stroke();
    ctx.restore();

    // Emoji o icono vectorial de transporte aumentado
    ctx.save();
    ctx.font = '40px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(activeIcon, currentPos.x, currentPos.y + 1);
    ctx.restore();

    // 7. HUD Vintage mejorado (panel superior izquierdo con telemetría)
    const totalKm = options.distanciaKm || 0;
    const kmInicioA = options.distanciaInicioTramoKm != null ? options.distanciaInicioTramoKm : 0;
    const kmTotalViaje = (options.distanciaTotalViajeKm && options.distanciaTotalViajeKm > 0)
      ? options.distanciaTotalViajeKm
      : (kmInicioA + totalKm);

    // Helper de formateo de km para evitar ceros innecesarios (ej. 0.0, 3.36, 9.65)
    const fmtKm = (v: number): string => {
      if (v == null || isNaN(v)) return '0.0';
      const s2 = v.toFixed(2);
      return s2.endsWith('0') ? v.toFixed(1) : s2;
    };

    const strKmHastaA = fmtKm(kmInicioA);
    const strKmTramo = fmtKm(totalKm);
    const strKmTotalViaje = fmtKm(kmTotalViaje);
    // Formato exacto solicitado por el usuario:
    // "distancia punto inicial a punto A / distancia punto A a punto B - kilómetros totales"
    const odometroTexto = `📍 ${strKmHastaA} / ${strKmTramo} - ${strKmTotalViaje} km`;

    const modoEtiqueta = this.obtenerNombreModoTransporte(activeMode);
    const modoLower = (activeMode || '').toLowerCase();

    // ── Duración y velocidad reales según medio de transporte y marcas de tiempo ──
    let duracionRealSeg = 0;
    let velocidadRealKmh = 0;

    // A) Intentar calcular la duración real a partir de horaSalida y horaLlegada
    const parseHoraEnSeg = (hStr?: string): number | null => {
      if (!hStr) return null;
      const m = hStr.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
      if (!m) return null;
      return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + (m[3] ? parseInt(m[3], 10) : 0);
    };

    const sSalida = parseHoraEnSeg(options.horaSalida);
    const sLlegada = parseHoraEnSeg(options.horaLlegada);
    if (sSalida !== null && sLlegada !== null) {
      let diff = sLlegada - sSalida;
      if (diff < 0) {
        // Detección de desfase de huso horario entre GPX (UTC) y fotos (local CEST / CET):
        // Si sLlegada está en UTC y sSalida en hora local (o viceversa), comprobar compensaciones (+2h, +1h, etc.)
        let resueltoTz = false;
        for (const tzOffsetHours of [2, 1, 3, -1, -2]) {
          const testDiff = diff + tzOffsetHours * 3600;
          if (testDiff >= 30 && testDiff <= 3600 * 6) {
            const testSpeed = totalKm > 0 ? (totalKm / testDiff) * 3600 : 0;
            if (testSpeed >= 3.0 && testSpeed <= 140.0) {
              diff = testDiff;
              resueltoTz = true;
              break;
            }
          }
        }
        if (!resueltoTz) {
          diff += 24 * 3600; // Paso real por medianoche
        }
      }
      if (diff >= 30 && diff <= 3600 * 24) {
        duracionRealSeg = diff;
      }
    }

    // B) Si no hay horas válidas, intentar con los timestamps de los puntos GPX
    if (!duracionRealSeg && points.length > 1) {
      const pIni = points[0];
      const pFin = points[points.length - 1];
      const tIni = pIni?.time instanceof Date ? pIni.time.getTime() : (typeof pIni?.time === 'number' ? pIni.time : undefined);
      const tFin = pFin?.time instanceof Date ? pFin.time.getTime() : (typeof pFin?.time === 'number' ? pFin.time : undefined);
      if (tIni && tFin && tFin > tIni) {
        const diffMs = tFin - tIni;
        const diffSec = diffMs > 1000000000 ? Math.round(diffMs / 1000) : Math.round(diffMs);
        if (diffSec >= 30 && diffSec <= 3600 * 48) {
          duracionRealSeg = diffSec;
        }
      }
    }

    // C) Velocidad de referencia estándar según modo de transporte si no hay duración o para sanear valores irreales
    let velReferenciaKmh = 4.5; // Caminando por defecto
    if (modoLower.includes('bici') || modoLower.includes('cycl')) {
      velReferenciaKmh = 16.0;
    } else if (modoLower.includes('car') || modoLower.includes('coche') || modoLower.includes('driving')) {
      velReferenciaKmh = totalKm < 15 ? 42.0 : 75.0;
    } else if (modoLower.includes('bus') || modoLower.includes('autobus')) {
      velReferenciaKmh = 35.0;
    } else if (modoLower.includes('tren') || modoLower.includes('train')) {
      velReferenciaKmh = 90.0;
    } else if (modoLower.includes('avion') || modoLower.includes('flight')) {
      velReferenciaKmh = 650.0;
    } else if (modoLower.includes('moto')) {
      velReferenciaKmh = 50.0;
    } else {
      velReferenciaKmh = 4.5;
    }

    if (duracionRealSeg > 0 && totalKm > 0) {
      velocidadRealKmh = (totalKm / duracionRealSeg) * 3600;
      // Sanear valores absurdos (por ejemplo errores de GPS, reloj desajustado o desfases)
      let esAbsurdo = false;
      if (modoLower.includes('walk') || modoLower.includes('pie') || modoLower.includes('foot') || modoLower.includes('hiking')) {
        if (velocidadRealKmh < 1.0 || velocidadRealKmh > 12.0) esAbsurdo = true;
      } else if (modoLower.includes('bici') || modoLower.includes('cycl')) {
        if (velocidadRealKmh < 3.0 || velocidadRealKmh > 55.0) esAbsurdo = true;
      } else if (modoLower.includes('bus') || modoLower.includes('autobus')) {
        if (velocidadRealKmh < 5.0 || velocidadRealKmh > 120.0) esAbsurdo = true;
      } else if (modoLower.includes('tren') || modoLower.includes('train')) {
        if (velocidadRealKmh < 10.0 || velocidadRealKmh > 350.0) esAbsurdo = true;
      } else if (modoLower.includes('avion') || modoLower.includes('flight')) {
        if (velocidadRealKmh < 100.0 || velocidadRealKmh > 1100.0) esAbsurdo = true;
      } else {
        // Coche, moto u otros vehículos motorizados
        if (velocidadRealKmh < 5.0 || velocidadRealKmh > 200.0) esAbsurdo = true;
      }

      // Si es absurdo, comprobar si los puntos GPX directos tienen timestamps consistentes
      if (esAbsurdo && points.length > 1) {
        const pIni = points[0];
        const pFin = points[points.length - 1];
        const tIni = pIni?.time instanceof Date ? pIni.time.getTime() : (typeof pIni?.time === 'number' ? pIni.time : undefined);
        const tFin = pFin?.time instanceof Date ? pFin.time.getTime() : (typeof pFin?.time === 'number' ? pFin.time : undefined);
        if (tIni && tFin && tFin > tIni) {
          const diffSec = Math.round((tFin - tIni) / 1000);
          if (diffSec >= 30) {
            const vGpx = (totalKm / diffSec) * 3600;
            if (vGpx >= 4.0 && vGpx <= 140.0) {
              duracionRealSeg = diffSec;
              velocidadRealKmh = vGpx;
              esAbsurdo = false;
            }
          }
        }
      }

      if (esAbsurdo) {
        velocidadRealKmh = velReferenciaKmh;
        duracionRealSeg = Math.round((totalKm / velReferenciaKmh) * 3600);
      }
    } else {
      velocidadRealKmh = velReferenciaKmh;
      duracionRealSeg = totalKm > 0 ? Math.round((totalKm / velReferenciaKmh) * 3600) : 300;
    }

    // Tiempo transcurrido real
    const elapsedRealSeg = Math.round(duracionRealSeg * progress);
    const hh = Math.floor(elapsedRealSeg / 3600);
    const mm = Math.floor((elapsedRealSeg % 3600) / 60);
    const ss = Math.floor(elapsedRealSeg % 60);
    const cronoStr = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
    const kmhStr = velocidadRealKmh < 10 ? velocidadRealKmh.toFixed(1) : Math.round(velocidadRealKmh).toString();

    // Formatear fecha del tramo (si disponible)
    let fechaStr = '';
    if (options.fecha) {
      const parts = options.fecha.split('-');
      if (parts.length === 3) {
        fechaStr = `${parts[2]}/${parts[1]}/${parts[0]}`;
      }
    }

    const tieneTitulo = Boolean(options.titulo && options.titulo.trim().length > 0);
    const hudW = tieneTitulo ? 520 : 450;
    const hudH = tieneTitulo ? 122 : 96;

    ctx.save();
    // Panel HUD ampliado (fondo oscuro semiopaco tipo dashcam)
    ctx.fillStyle = 'rgba(15, 12, 8, 0.88)';
    ctx.strokeStyle = activeColor;
    ctx.lineWidth = 2.5;
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 5;
    ctx.beginPath();
    ctx.roundRect(20, 16, hudW, hudH, 12);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    ctx.save();

    const f0y = 35;
    const f1y = tieneTitulo ? 63 : 38;
    const f2y = tieneTitulo ? 93 : 68;
    const barY = tieneTitulo ? 116 : 92;

    if (tieneTitulo) {
      // ── Fila 0: Título del recorrido + Badge dorado de km ─────────────────────
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 14.5px "Cinzel", "Outfit", "Segoe UI", sans-serif';

      let titTexto = options.titulo!.toUpperCase();
      const maxTitW = hudW - 130;
      if (ctx.measureText(titTexto).width > maxTitW) {
        while (ctx.measureText(titTexto + '…').width > maxTitW && titTexto.length > 5) {
          titTexto = titTexto.slice(0, -1);
        }
        titTexto += '…';
      }
      ctx.fillText(titTexto, 34, f0y);

      // Badge dorado de distancia a la derecha (distancia del subtramo A -> B)
      const badgeKm = `${strKmTramo} km`;
      ctx.font = 'bold 12.5px "Courier New", monospace';
      const bkW = ctx.measureText(badgeKm).width + 16;
      const bkX = 20 + hudW - bkW - 14;
      ctx.fillStyle = 'rgba(212, 175, 55, 0.22)';
      ctx.beginPath();
      ctx.roundRect(bkX, f0y - 10, bkW, 20, 10);
      ctx.fill();
      ctx.strokeStyle = '#d4af37';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = '#facc15';
      ctx.textAlign = 'center';
      ctx.fillText(badgeKm, bkX + bkW / 2, f0y + 0.5);

      // Línea separadora tenue bajo el título
      ctx.fillStyle = 'rgba(240, 232, 216, 0.2)';
      ctx.fillRect(34, f0y + 13, hudW - 28, 1);
    }

    // ── Fila 1: Icono + Modo + Fecha + Cronómetro ─────────────────────────────
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    // Icono de transporte (emoji)
    ctx.font = '18px sans-serif';
    ctx.fillText(activeIcon, 34, f1y);

    // Nombre del modo
    ctx.fillStyle = '#f0e8d8';
    ctx.font = 'bold 14px "Courier New", monospace';
    ctx.fillText(modoEtiqueta.toUpperCase(), 60, f1y);

    // Separador
    ctx.fillStyle = 'rgba(240,232,216,0.4)';
    ctx.fillRect(180, f1y - 9, 1, 18);

    // Fecha
    if (fechaStr) {
      ctx.fillStyle = '#c9b88a';
      ctx.font = '12px "Courier New", monospace';
      ctx.fillText(`📅 ${fechaStr}`, 190, f1y);
    }

    // Separador
    ctx.fillStyle = 'rgba(240,232,216,0.4)';
    ctx.fillRect(305, f1y - 9, 1, 18);

    // Cronómetro
    ctx.fillStyle = '#7dffb0';
    ctx.font = 'bold 15px "Courier New", monospace';
    ctx.fillText(`⏱ ${cronoStr}`, 316, f1y);

    // ── Fila 2: Velocidad + Distancia + Porcentaje ─────────────────────────────
    // Velocidad instantánea real
    ctx.fillStyle = '#ffd060';
    ctx.font = 'bold 18px "Courier New", monospace';
    ctx.fillText(`${kmhStr}`, 34, f2y);
    const velW = ctx.measureText(kmhStr).width;
    ctx.fillStyle = '#c9b88a';
    ctx.font = '11px "Courier New", monospace';
    ctx.fillText('km/h', 34 + velW + 3, f2y + 1);

    // Separador
    const sep1X = Math.max(115, 34 + velW + ctx.measureText('km/h').width + 12);
    ctx.fillStyle = 'rgba(240,232,216,0.4)';
    ctx.fillRect(sep1X, f2y - 10, 1, 20);

    // Distancia formateada (formato: [hasta A] / [A a B] - [total viaje] km)
    ctx.fillStyle = '#f0e8d8';
    ctx.font = '13px "Courier New", monospace';
    ctx.fillText(odometroTexto, sep1X + 10, f2y);

    // Separador
    ctx.fillStyle = 'rgba(240,232,216,0.4)';
    ctx.fillRect(hudW - 85, f2y - 10, 1, 20);

    // Porcentaje
    ctx.fillStyle = '#c9b88a';
    ctx.font = 'bold 14px "Courier New", monospace';
    ctx.fillText(`${Math.round(progress * 100)}%`, hudW - 77, f2y);

    // ── Barra de progreso inferior ─────────────────────────────────────────────
    const barX = 20;
    const barW = hudW;
    const barH = 6;
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(barX, barY, barW, barH);
    // Gradiente de progreso
    const grad = ctx.createLinearGradient(barX, 0, barX + barW * progress, 0);
    grad.addColorStop(0, activeColor);
    grad.addColorStop(1, '#ffffff');
    ctx.fillStyle = grad;
    ctx.fillRect(barX, barY, Math.max(barH, barW * progress), barH);

    ctx.restore();
  }

  /** Convierte un color hex #rrggbb a string "r,g,b" para rgba() */
  private hexToRgb(hex: string): string {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `${r},${g},${b}`;
  }

  /**
   * Descarga y compone los tiles cartográficos para el fondo del canvas usando OpenStreetMap nativo 1:1.
   */
  private async cargarTilesFondo(
    ctx: CanvasRenderingContext2D,
    centerWorld: { x: number; y: number },
    zoom: number,
    width: number,
    height: number,
    tipoMapa: 'satelite' | 'calles' = 'satelite'
  ): Promise<void> {
    // Fondo de pergamino de seguridad
    ctx.fillStyle = '#f7efe0';
    ctx.fillRect(0, 0, width, height);

    try {
      const numTiles = Math.pow(2, zoom);
      const minTileX = Math.floor((centerWorld.x - width / 2) / 256);
      const maxTileX = Math.floor((centerWorld.x + width / 2) / 256);
      const minTileY = Math.floor((centerWorld.y - height / 2) / 256);
      const maxTileY = Math.floor((centerWorld.y + height / 2) / 256);

      const tilePromises: Promise<void>[] = [];
      const subdomains = ['a', 'b', 'c'];

      for (let tx = minTileX; tx <= maxTileX; tx++) {
        for (let ty = minTileY; ty <= maxTileY; ty++) {
          if (ty < 0 || ty >= numTiles) continue;
          const wrappedX = ((tx % numTiles) + numTiles) % numTiles;
          const sub = subdomains[Math.abs(wrappedX + ty) % subdomains.length];

          // Selección dinámica según estilo: Satélite Esri o Callejero OpenStreetMap
          let primaryUrl: string;
          let fallbackUrl: string;
          if (tipoMapa === 'calles') {
            primaryUrl = `https://${sub}.tile.openstreetmap.org/${zoom}/${wrappedX}/${ty}.png`;
            fallbackUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${zoom}/${ty}/${wrappedX}`;
          } else {
            primaryUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${zoom}/${ty}/${wrappedX}`;
            fallbackUrl = `https://${sub}.tile.openstreetmap.org/${zoom}/${wrappedX}/${ty}.png`;
          }

          const tileScreenX = Math.round(width / 2 + (tx * 256 - centerWorld.x));
          const tileScreenY = Math.round(height / 2 + (ty * 256 - centerWorld.y));

          tilePromises.push(
            this.cargarTileImagenConFallback(primaryUrl, fallbackUrl).then((img) => {
              ctx.drawImage(img, tileScreenX, tileScreenY, 256, 256);
            }).catch(() => {
              // Si falla un tile individual, el tono pergamino base cubre la zona limpiamente
            })
          );
        }
      }

      await Promise.all(tilePromises);

      // Tinte pergamino sutil sobre los tiles para integrar con el estilo vintage del fotolibro
      ctx.save();
      ctx.fillStyle = 'rgba(247, 239, 224, 0.16)';
      ctx.fillRect(0, 0, width, height);

      // Sutil viñeta en los bordes para dar aspecto de mapa antiguo
      const grad = ctx.createRadialGradient(
        width / 2, height / 2, Math.min(width, height) * 0.45,
        width / 2, height / 2, Math.max(width, height) * 0.75
      );
      grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
      grad.addColorStop(1, 'rgba(80, 50, 20, 0.12)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();

    } catch (e) {
      console.warn('⚠️ [RouteVideoGenerator] Fallo cargando tiles, usando pergamino base:', e);
    }
  }

  private cargarTileImagenConFallback(primaryUrl: string, fallbackUrl: string): Promise<HTMLImageElement> {
    return this.cargarTileImagen(primaryUrl).catch(() => this.cargarTileImagen(fallbackUrl));
  }

  private cargarTileImagen(url: string): Promise<HTMLImageElement> {
    if (this.tileCache.has(url)) {
      return Promise.resolve(this.tileCache.get(url)!);
    }
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        this.tileCache.set(url, img);
        resolve(img);
      };
      img.onerror = reject;
      img.src = url;
    });
  }

  private obtenerIconoTransporte(modo: string): string {
    const m = (modo || '').toLowerCase();
    if (m.includes('boat') || m.includes('barco') || m.includes('crucero') || m.includes('ship') || m.includes('ferry') || m.includes('mar') || m.includes('embarc') || m.includes('kayak')) return '🚢';
    if (m.includes('plane') || m.includes('avion') || m.includes('vuelo') || m.includes('flight')) return '✈️';
    if (m.includes('train') || m.includes('tren') || m.includes('metro') || m.includes('ferrocarril')) return '🚆';
    if (m.includes('bici') || m.includes('cycling') || m.includes('bike') || m.includes('bicycle')) return '🚴';
    if (m.includes('bus') || m.includes('autobus') || m.includes('autocar')) return '🚌';
    if (m.includes('walk') || m.includes('andando') || m.includes('caminar') || m.includes('pie')) return '🚶';
    if (m.includes('coche') || m.includes('car') || m.includes('driving') || m.includes('auto') || m.includes('taxi')) return '🚗';
    return '🚗';
  }

  private obtenerColorTransporte(modo: string): string {
    const m = (modo || '').toLowerCase();
    if (m.includes('boat') || m.includes('barco') || m.includes('crucero') || m.includes('ship') || m.includes('ferry') || m.includes('mar') || m.includes('embarc')) return '#0284c7';
    if (m.includes('plane') || m.includes('avion') || m.includes('vuelo') || m.includes('flight')) return '#7c3aed';
    if (m.includes('train') || m.includes('tren') || m.includes('metro') || m.includes('ferrocarril')) return '#d97706';
    if (m.includes('bici') || m.includes('cycling') || m.includes('bike') || m.includes('bicycle')) return '#ea580c';
    if (m.includes('bus') || m.includes('autobus') || m.includes('autocar')) return '#a855f7';
    if (m.includes('walk') || m.includes('andando') || m.includes('caminar') || m.includes('pie')) return '#059669';
    return '#dc2626'; // Coche / default
  }

  private obtenerNombreModoTransporte(modo: string): string {
    const m = (modo || '').toLowerCase();
    if (m.includes('boat') || m.includes('barco') || m.includes('crucero') || m.includes('ship') || m.includes('ferry') || m.includes('mar')) return 'En Barco';
    if (m.includes('plane') || m.includes('avion') || m.includes('vuelo') || m.includes('flight')) return 'En Vuelo';
    if (m.includes('train') || m.includes('tren') || m.includes('metro')) return 'En Tren';
    if (m.includes('bici') || m.includes('cycling') || m.includes('bike')) return 'En Bicicleta';
    if (m.includes('bus') || m.includes('autobus') || m.includes('autocar')) return 'En Autobús';
    if (m.includes('walk') || m.includes('andando') || m.includes('caminar') || m.includes('pie')) return 'A pie';
    return 'En Ruta';
  }
  /**
   * Genera una imagen estática ultra nítida de un mapa general o itinerario
   * con la cartografía satélite/calles, el recorrido completo en dorado/carmesí,
   * y una cabecera con el título del viaje o itinerario.
   */
  public async generarSnapshotMapa(
    trackGpx: string,
    titulo: string,
    subtitulo: string = '',
    distanciaKm?: number,
    width: number = 1920,
    height: number = 1080,
    puntosClave?: PuntoClaveMapa[]
  ): Promise<HTMLImageElement> {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;

    await this.renderizarSnapshotMapaEnCanvas(canvas, ctx, trackGpx, titulo, subtitulo, distanciaKm, width, height, puntosClave);
    return await this.canvasAImagen(canvas);
  }

  /**
   * Genera el snapshot visual panorámico en 1080p del mapa (general o de itinerario)
   * y lo sube al backend para que forme parte de la película completa y del álbum.
   */
  public async generarYSubirSnapshotMapa(
    viajeId: number,
    trackGpx: string,
    titulo: string,
    subtitulo: string = '',
    distanciaKm?: number,
    tipo: 'general' | 'itinerario' | 'subtramo' = 'general',
    itinerarioId?: number,
    puntosClave?: PuntoClaveMapa[],
    tipoMapa: 'satelite' | 'calles' = 'satelite',
    nombreArchivoCustom?: string,
    tipoTransporte: string = 'driving',
    optionsExtra?: any
  ): Promise<string> {
    const canvas = document.createElement('canvas');
    canvas.width = 1920;
    canvas.height = 1080;
    const ctx = canvas.getContext('2d')!;

    if (tipo === 'subtramo') {
      await this.renderizarSnapshotSubtramoEnCanvas(
        canvas,
        ctx,
        trackGpx,
        titulo,
        distanciaKm,
        1920,
        1080,
        tipoTransporte,
        tipoMapa || 'satelite',
        optionsExtra
      );
    } else {
      await this.renderizarSnapshotMapaEnCanvas(canvas, ctx, trackGpx, titulo, subtitulo, distanciaKm, 1920, 1080, puntosClave, tipoMapa, tipoTransporte);
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => {
        if (b) resolve(b);
        else reject(new Error('Error generando blob del snapshot de mapa'));
      }, 'image/jpeg', 0.94);
    });

    const fileName = nombreArchivoCustom || (
      tipo === 'itinerario' && itinerarioId
        ? `mapa_itinerario_${itinerarioId}.jpg`
        : `mapa_general_${viajeId}.jpg`
    );

    const formData = new FormData();
    formData.append('imagen', blob, fileName);
    formData.append('tipo', tipo);
    formData.append('fileName', fileName);
    if (itinerarioId) formData.append('itinerarioId', String(itinerarioId));

    const backendUrl = environment.apiUrl || 'http://localhost:3000';
    const resp = await firstValueFrom(
      this.http.post<{ success: boolean; url: string }>(`${backendUrl}/api/viajes/${viajeId}/mapa-snapshot`, formData)
    );

    return resp.url;
  }

  /**
   * 🌟 Renderiza un snapshot de alta fidelidad para subtramos/recorridos
   * Idéntico al último fotograma de la animación: Satélite Esri, trazado verde con halo blanco,
   * tarjeta flotante de Salida (Punto A), tarjeta de Llegada (Punto B), avatar del vehículo/caminante
   * y panel HUD vintage de telemetría superior.
   */
  public async renderizarSnapshotSubtramoEnCanvas(
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    trackGpx: string,
    titulo: string,
    distanciaKm?: number,
    width: number = 1920,
    height: number = 1080,
    tipoTransporte: string = 'driving',
    tipoMapa: 'satelite' | 'calles' = 'satelite',
    optionsExtra?: any
  ): Promise<void> {
    if (!trackGpx || trackGpx.trim() === '') return;

    let points = this.gpxService.parseGpx(trackGpx);
    if (!points || points.length === 0) return;

    if (optionsExtra?.transportSegments && optionsExtra.transportSegments.length > 0) {
      points = this.gpxService.applyTransportSegments(points, optionsExtra.transportSegments);
    }
    points = this.densificarSaltosGps(points, 80);

    let distAcum = 0;
    points[0].distAcum = 0;
    for (let i = 1; i < points.length; i++) {
      const d = this.gpxService.getDistance(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng);
      distAcum += d;
      points[i].distAcum = distAcum;
    }

    // 0. Asegurar información estructurada de Salida (Punto A) y Llegada (Punto B)
    let infoOrigen = optionsExtra?.origenInfo;
    let infoDestino = optionsExtra?.destinoInfo;

    if (!infoOrigen && points.length > 0) {
      if (optionsExtra?.origenDireccion) {
        infoOrigen = this.geocodificacionService.parsearDireccionTexto(optionsExtra.origenDireccion);
      } else {
        try {
          infoOrigen = await this.geocodificacionService.obtenerInfoUbicacionPunto(points[0].lat, points[0].lng);
        } catch (e) {}
      }
    }

    if (!infoDestino && points.length > 0) {
      const pUltimo = points[points.length - 1];
      if (optionsExtra?.destinoDireccion) {
        infoDestino = this.geocodificacionService.parsearDireccionTexto(optionsExtra.destinoDireccion);
      } else {
        try {
          infoDestino = await this.geocodificacionService.obtenerInfoUbicacionPunto(pUltimo.lat, pUltimo.lng);
        } catch (e) {}
      }
    }

    // 1. Calcular Bounding Box Geográfico
    let minLat = Infinity, maxLat = -Infinity;
    let minLng = Infinity, maxLng = -Infinity;
    for (const p of points) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
    }

    const centerLat = (minLat + maxLat) / 2;
    const centerLng = (minLng + maxLng) / 2;

    const padX = 75;
    const padTop = 115;
    const padBottom = 75;
    const availW = width - 2 * padX;
    const availH = height - (padTop + padBottom);

    const latLngToWorld = (lat: number, lng: number, z: number) => {
      const scale = 256 * Math.pow(2, z);
      const x = ((lng + 180) / 360) * scale;
      const safeLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
      const latRad = (safeLat * Math.PI) / 180;
      const y = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) * 0.5 * scale;
      return { x, y };
    };

    let bestZoom = 17;
    for (let z = 17; z >= 4; z--) {
      const pMin = latLngToWorld(minLat, minLng, z);
      const pMax = latLngToWorld(maxLat, maxLng, z);
      const spanW = Math.abs(pMax.x - pMin.x);
      const spanH = Math.abs(pMax.y - pMin.y);
      if (spanW <= availW && spanH <= availH) {
        bestZoom = z;
        break;
      }
    }

    const centerWorld = latLngToWorld(centerLat, centerLng, bestZoom);
    const offsetYCentro = (padTop - padBottom) / 2;
    const proyectar = (lat: number, lng: number) => {
      const w = latLngToWorld(lat, lng, bestZoom);
      return {
        x: Math.round(width / 2 + (w.x - centerWorld.x)),
        y: Math.round((height / 2 + offsetYCentro) + (w.y - centerWorld.y))
      };
    };

    const canvasPoints = points.map(p => ({
      ...proyectar(p.lat, p.lng),
      time: p.time,
      ele: p.ele,
      mode: p.mode || tipoTransporte || 'walking',
      distAcum: p.distAcum
    }));

    // Pre-cargar tiles Satélite de Esri World Imagery
    await this.cargarTilesFondo(ctx, centerWorld, bestZoom, width, height, tipoMapa || 'satelite');

    const fondoCanvas = document.createElement('canvas');
    fondoCanvas.width = width;
    fondoCanvas.height = height;
    const fondoCtx = fondoCanvas.getContext('2d')!;
    fondoCtx.drawImage(canvas, 0, 0);

    const transportIcon = this.obtenerIconoTransporte(tipoTransporte || 'walking');
    const colorRuta = this.obtenerColorTransporte(tipoTransporte || 'walking');

    const options: RouteVideoOptions = {
      trackGpx,
      transportMode: (tipoTransporte || 'walking') as any,
      distanciaKm: distanciaKm || (distAcum / 1000),
      distanciaInicioTramoKm: optionsExtra?.distanciaInicioTramoKm != null ? optionsExtra.distanciaInicioTramoKm : 0,
      distanciaTotalViajeKm: optionsExtra?.distanciaTotalViajeKm || 0,
      duracionSegundos: optionsExtra?.duracionSegundos,
      fecha: optionsExtra?.fecha,
      horaSalida: optionsExtra?.horaSalida,
      horaLlegada: optionsExtra?.horaLlegada,
      origenDireccion: optionsExtra?.origenDireccion,
      destinoDireccion: optionsExtra?.destinoDireccion,
      titulo: titulo,
      tipoMapa: tipoMapa || 'satelite'
    };

    // Renderizado del fotograma completo de llegada (progreso 1.0)
    this.dibujarFotograma(
      ctx,
      fondoCanvas,
      canvasPoints,
      1.0,
      width,
      height,
      colorRuta,
      transportIcon,
      options,
      infoOrigen,
      infoDestino
    );
  }

  /**
   * Consulta al backend si ya existe un snapshot pre-renderizado para el viaje o itinerario
   */
  public async verificarSnapshotExiste(
    viajeId: number,
    tipo: 'general' | 'itinerario' = 'general',
    itinerarioId?: number
  ): Promise<{ exists: boolean; url: string | null }> {
    const backendUrl = environment.apiUrl || 'http://localhost:3000';
    let url = `${backendUrl}/api/viajes/${viajeId}/mapa-snapshot?tipo=${tipo}`;
    if (itinerarioId) url += `&itinerarioId=${itinerarioId}`;
    try {
      return await firstValueFrom(this.http.get<{ exists: boolean; url: string | null }>(url));
    } catch {
      return { exists: false, url: null };
    }
  }

  public async renderizarSnapshotMapaEnCanvas(
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    trackGpx: string,
    titulo: string,
    subtitulo: string = '',
    distanciaKm?: number,
    width: number = 1920,
    height: number = 1080,
    puntosClave?: PuntoClaveMapa[],
    tipoMapa: 'satelite' | 'calles' = 'calles',
    tipoTransporte: string = 'driving'
  ): Promise<void> {
    // Fondo base neutro
    ctx.fillStyle = tipoMapa === 'calles' ? '#f4ebd8' : '#0a1128';
    ctx.fillRect(0, 0, width, height);

    if (!trackGpx || trackGpx.trim() === '') {
      ctx.fillStyle = '#1c120c';
      ctx.fillRect(80, 80, width - 160, height - 160);
      ctx.strokeStyle = '#d4af37';
      ctx.lineWidth = 4;
      ctx.strokeRect(100, 100, width - 200, height - 200);
      ctx.fillStyle = '#f3e5ab';
      ctx.font = 'bold 56px "Cinzel", Georgia, serif';
      ctx.textAlign = 'center';
      ctx.fillText(titulo.toUpperCase(), width / 2, height / 2 - 20);
      if (subtitulo) {
        ctx.font = 'italic 32px "Cinzel", Georgia, serif';
        ctx.fillText(subtitulo, width / 2, height / 2 + 50);
      }
      return;
    }

    try {
      const rawPoints = this.gpxService.parseGpx(trackGpx);
      if (!rawPoints || rawPoints.length === 0) {
        return;
      }

      let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
      for (const p of rawPoints) {
        if (p.lat < minLat) minLat = p.lat;
        if (p.lat > maxLat) maxLat = p.lat;
        if (p.lng < minLng) minLng = p.lng;
        if (p.lng > maxLng) maxLng = p.lng;
      }

      // Si se especifican puntos clave (destinos del crucero/viaje), asegurar que queden incluidos en el encuadre
      if (puntosClave && puntosClave.length > 0) {
        for (const pt of puntosClave) {
          if (pt.lat < minLat) minLat = pt.lat;
          if (pt.lat > maxLat) maxLat = pt.lat;
          if (pt.lng < minLng) minLng = pt.lng;
          if (pt.lng > maxLng) maxLng = pt.lng;
        }
      }

      const centerLat = (minLat + maxLat) / 2;
      const centerLng = (minLng + maxLng) / 2;

      const padX = 220;
      const padY = 220;
      const availW = width - 2 * padX;
      const availH = height - 2 * padY;

      const latLngToWorld = (lat: number, lng: number, z: number) => {
        const scale = 256 * Math.pow(2, z);
        const x = ((lng + 180) / 360) * scale;
        const safeLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
        const latRad = (safeLat * Math.PI) / 180;
        const y = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) * 0.5 * scale;
        return { x, y };
      };

      let bestZoom = 15;
      for (let z = 15; z >= 3; z--) {
        const pMin = latLngToWorld(minLat, minLng, z);
        const pMax = latLngToWorld(maxLat, maxLng, z);
        const spanW = Math.abs(pMax.x - pMin.x);
        const spanH = Math.abs(pMax.y - pMin.y);
        if (spanW <= availW && spanH <= availH) {
          bestZoom = z;
          break;
        }
      }

      const centerWorld = latLngToWorld(centerLat, centerLng, bestZoom);
      const proyectar = (lat: number, lng: number) => {
        const w = latLngToWorld(lat, lng, bestZoom);
        return {
          x: Math.round(width / 2 + (w.x - centerWorld.x)),
          y: Math.round(height / 2 + (w.y - centerWorld.y))
        };
      };

      await this.cargarTilesFondo(ctx, centerWorld, bestZoom, width, height, tipoMapa);

      if (rawPoints.length > 1) {
        ctx.save();
        ctx.beginPath();
        const startPt = proyectar(rawPoints[0].lat, rawPoints[0].lng);
        ctx.moveTo(startPt.x, startPt.y);
        for (let i = 1; i < rawPoints.length; i++) {
          const pt = proyectar(rawPoints[i].lat, rawPoints[i].lng);
          ctx.lineTo(pt.x, pt.y);
        }

        // Trazo exterior blanco de contraste
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 11;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();

        // Trazo interior coloreado de la ruta (rojo/transporte para formato mapa)
        const colorModo = this.obtenerColorTransporte(tipoTransporte || 'driving');
        ctx.strokeStyle = tipoMapa === 'calles' ? (colorModo || '#dc2626') : '#00D2FF';
        ctx.lineWidth = 6;
        ctx.stroke();
        ctx.restore();

        // Si tenemos puntos clave destacados (ej: paradas de crucero o puntos A y B de itinerario), los dibujamos con cartelas grandes y legibles
        if (puntosClave && puntosClave.length > 0) {
          // Detectar si punto A y punto B están prácticamente en la misma posición (ruta circular)
          const esRutaCircularOCercana = puntosClave.length === 2 && (() => {
            const p0 = proyectar(puntosClave[0].lat, puntosClave[0].lng);
            const p1 = proyectar(puntosClave[1].lat, puntosClave[1].lng);
            return Math.hypot(p0.x - p1.x, p0.y - p1.y) < 70;
          })();

          puntosClave.forEach((p, idx) => {
            let pt = proyectar(p.lat, p.lng);
            if (pt.x < -100 || pt.x > width + 100 || pt.y < -100 || pt.y > height + 100) return;

            // Si es circular/coincidente, separamos levemente los pines para que ambos se vean perfectamente
            if (esRutaCircularOCercana) {
              if (idx === 0) pt = { x: pt.x - 14, y: pt.y };
              else if (idx === 1) pt = { x: pt.x + 14, y: pt.y };
            }

            const letraPin = p.letra || (p.numero ? String(p.numero) : (idx === 0 ? 'A' : (idx === puntosClave.length - 1 ? 'B' : String(idx + 1))));
            const esInicio = idx === 0;
            const esFin = idx === puntosClave.length - 1;
            const colorPin = p.color || (esInicio ? '#10b981' : (esFin ? '#ef4444' : '#00d2ff'));

            ctx.save();

            // 1. Halo / Resplandor circular suave
            const gradHalo = ctx.createRadialGradient(pt.x, pt.y, 8, pt.x, pt.y, 36);
            gradHalo.addColorStop(0, colorPin === '#10b981' ? 'rgba(16, 185, 129, 0.45)' : (colorPin === '#ef4444' ? 'rgba(239, 68, 68, 0.45)' : 'rgba(0, 210, 255, 0.45)'));
            gradHalo.addColorStop(1, 'rgba(0, 0, 0, 0)');
            ctx.fillStyle = gradHalo;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 36, 0, Math.PI * 2);
            ctx.fill();

            // 2. Pin circular con letra / número
            ctx.fillStyle = '#0f172a';
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 20, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = colorPin;
            ctx.lineWidth = 3.5;
            ctx.stroke();

            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 16px "Cinzel", "Outfit", "Segoe UI", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(letraPin), pt.x, pt.y + 1);

            // 3. Cartela grande y destacada con el nombre y dirección
            const linea1 = p.nombre;
            const linea2 = p.subtitulo || p.subtexto || '';
            const tieneSubtitulo = Boolean(linea2 && linea2.trim().length > 0);

            ctx.font = tieneSubtitulo ? 'bold 15px "Outfit", "Segoe UI", sans-serif' : 'bold 18px "Cinzel", "Outfit", "Segoe UI", sans-serif';
            const w1 = ctx.measureText(linea1.toUpperCase()).width;
            let w2 = 0;
            if (tieneSubtitulo) {
              ctx.font = '600 13px "Outfit", "Segoe UI", sans-serif';
              w2 = ctx.measureText(linea2).width;
            }
            const tagPadX = 20;
            const tagW = Math.max(Math.max(w1, w2) + tagPadX * 2, 140);
            const tagH = tieneSubtitulo ? 56 : 44;

            let tagX: number;
            let tagY: number;
            let flechaDir: 'abajo' | 'arriba' | 'derecha' | 'izquierda' = 'abajo';

            if (esRutaCircularOCercana) {
              if (idx === 0) {
                tagX = pt.x - tagW - 16;
                tagY = pt.y - tagH / 2;
                flechaDir = 'derecha';
              } else {
                tagX = pt.x + 16;
                tagY = pt.y - tagH / 2;
                flechaDir = 'izquierda';
              }
            } else {
              tagY = pt.y - tagH - 22;
              flechaDir = 'abajo';
              if (pt.y < 230) {
                tagY = pt.y + 28;
                flechaDir = 'arriba';
              }
              tagX = pt.x - tagW / 2;
            }

            // Clamping para no salirse de la pantalla
            if (tagX < 30) tagX = 30;
            if (tagX + tagW > width - 30) tagX = width - 30 - tagW;
            if (tagY < 30) tagY = 30;
            if (tagY + tagH > height - 30) tagY = height - 30 - tagH;

            // Sombra envolvente
            ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
            ctx.shadowBlur = 18;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = 6;

            // Fondo cartela
            ctx.fillStyle = 'rgba(15, 23, 42, 0.94)';
            this.dibujarRectanguloRedondeado(ctx, tagX, tagY, tagW, tagH, 10);
            ctx.fill();

            ctx.shadowColor = 'transparent';

            // Borde cartela
            ctx.strokeStyle = colorPin;
            ctx.lineWidth = 2.5;
            this.dibujarRectanguloRedondeado(ctx, tagX, tagY, tagW, tagH, 10);
            ctx.stroke();

            // Puntero triangular hacia el pin
            ctx.fillStyle = colorPin;
            ctx.beginPath();
            if (flechaDir === 'abajo') {
              ctx.moveTo(pt.x, pt.y - 22);
              ctx.lineTo(pt.x - 7, tagY + tagH);
              ctx.lineTo(pt.x + 7, tagY + tagH);
            } else if (flechaDir === 'arriba') {
              ctx.moveTo(pt.x, pt.y + 22);
              ctx.lineTo(pt.x - 7, tagY);
              ctx.lineTo(pt.x + 7, tagY);
            } else if (flechaDir === 'derecha') {
              ctx.moveTo(pt.x - 18, pt.y);
              ctx.lineTo(tagX + tagW, pt.y - 6);
              ctx.lineTo(tagX + tagW, pt.y + 6);
            } else if (flechaDir === 'izquierda') {
              ctx.moveTo(pt.x + 18, pt.y);
              ctx.lineTo(tagX, pt.y - 6);
              ctx.lineTo(tagX, pt.y + 6);
            }
            ctx.closePath();
            ctx.fill();

            // Textos dentro de la cartela
            if (tieneSubtitulo) {
              ctx.fillStyle = '#ffffff';
              ctx.font = 'bold 15px "Outfit", "Segoe UI", sans-serif';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(linea1.toUpperCase(), tagX + tagW / 2, tagY + 19);

              ctx.fillStyle = idx === 0 ? '#38bdf8' : (idx === puntosClave.length - 1 ? '#facc15' : '#cbd5e1');
              ctx.font = '600 13px "Outfit", "Segoe UI", sans-serif';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(linea2, tagX + tagW / 2, tagY + 39);
            } else {
              ctx.fillStyle = '#ffffff';
              ctx.font = 'bold 18px "Cinzel", "Outfit", "Segoe UI", sans-serif';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(linea1.toUpperCase(), tagX + tagW / 2, tagY + tagH / 2);
            }

            ctx.restore();
          });
        } else {
          // Marcadores Punto Inicial (A) y Punto Final (B) con icono de vehículo
          const pInicio = proyectar(rawPoints[0].lat, rawPoints[0].lng);
          const pFin = proyectar(rawPoints[rawPoints.length - 1].lat, rawPoints[rawPoints.length - 1].lng);

          const dibujarPin = (p: { x: number; y: number }, color: string, label: string) => {
            ctx.save();
            ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
            ctx.shadowBlur = 12;
            ctx.shadowOffsetY = 4;
            // Disco exterior blanco
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(p.x, p.y, 22, 0, Math.PI * 2);
            ctx.fill();
            // Disco interior coloreado
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 16, 0, Math.PI * 2);
            ctx.fill();
            // Letra identificadora
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 16px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, p.x, p.y + 0.5);
            ctx.restore();
          };

          dibujarPin(pInicio, '#15803d', 'A');
          dibujarPin(pFin, '#dc2626', 'B');

          // Icono del vehículo (coche/transporte) sobre el punto de llegada del recorrido
          const emojiVehiculo = this.obtenerIconoTransporte(tipoTransporte || 'driving');
          ctx.save();
          ctx.font = '32px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
          ctx.shadowBlur = 8;
          ctx.fillText(emojiVehiculo, pFin.x, pFin.y - 24);
          ctx.restore();
        }
      }

    } catch (err) {
      console.warn('⚠️ Error generando snapshot mapa:', err);
    }
  }

  private dibujarRectanguloRedondeado(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
  ): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  private canvasAImagen(canvas: HTMLCanvasElement): Promise<HTMLImageElement> {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.src = canvas.toDataURL('image/jpeg', 0.92);
    });
  }
}
