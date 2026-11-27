import { Component, Input, OnDestroy, ElementRef, ViewChild, AfterViewInit, OnChanges, SimpleChanges, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { GpxAnimationService, GpxPoint } from '../../servicios/gpx-animation.service';

/**
 * Mapa estático de un tramo: compone en un canvas las teselas de OpenStreetMap
 * y dibuja encima el recorrido, ajustado al tamaño real del hueco (nunca se recorta).
 */
@Component({
  selector: 'app-mini-mapa-gpx',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div #contenedor class="mini-mapa-gpx-container" [class.full-page-mode]="fullPage">
      <img *ngIf="imagen" [src]="imagen" class="mini-mapa-img" alt="Mapa de la ruta" />

      <div class="mini-mapa-info-badge" *ngIf="imagen && distanciaKm">
        <span class="badge-transporte-icono">{{ getTransportIcon() }}</span>
        <span class="badge-distancia-texto">{{ distanciaKm | number:'1.1-2' }} km</span>
      </div>

      <div class="mini-mapa-aviso" *ngIf="imagen && sinCallejero">Sin conexión con el mapa: solo se ve el recorrido</div>

      <div class="mini-mapa-spinner" *ngIf="!imagen">
        <div class="spinner-mini"></div>
      </div>
    </div>
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
    }

    .mini-mapa-gpx-container {
      position: relative;
      width: 100%;
      height: 100%;
      min-height: 200px;
      max-height: 295px;
      border-radius: 2px;
      overflow: hidden;
      background: #f4ebd8;
    }

    .mini-mapa-gpx-container.full-page-mode {
      min-height: 260px;
      max-height: 100%;
    }

    .mini-mapa-img {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
      pointer-events: none;
    }

    .mini-mapa-info-badge {
      position: absolute;
      bottom: 10px;
      right: 10px;
      background: rgba(255, 255, 255, 0.94);
      border: 1px solid rgba(191, 161, 95, 0.8);
      box-shadow: 0 3px 10px rgba(0, 0, 0, 0.22);
      border-radius: 20px;
      padding: 4px 10px;
      display: flex;
      align-items: center;
      gap: 6px;
      z-index: 10;
      pointer-events: none;
    }

    .badge-distancia-texto {
      font-family: 'Cinzel', 'Georgia', serif;
      font-size: 0.82rem;
      font-weight: 700;
      color: #2b1810;
    }

    .mini-mapa-aviso {
      position: absolute;
      top: 8px;
      left: 8px;
      right: 8px;
      text-align: center;
      font-size: 0.72rem;
      color: #6b4a1f;
    }

    .mini-mapa-spinner {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .spinner-mini {
      width: 34px;
      height: 34px;
      border: 3px solid rgba(139, 90, 43, 0.2);
      border-top-color: #8b5a2b;
      border-radius: 50%;
      animation: spinMini 0.75s linear infinite;
    }

    @keyframes spinMini {
      to { transform: rotate(360deg); }
    }
  `]
})
export class MiniMapaGpxComponent implements AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('contenedor', { static: true }) contenedor!: ElementRef<HTMLDivElement>;
  @Input() trackGpx: string = '';
  @Input() fullPage: boolean = false;
  @Input() transportMode: string = 'driving';
  @Input() distanciaKm?: number;

  imagen: string | null = null;
  sinCallejero = false;

  private static cache = new Map<string, string>();
  private observador: ResizeObserver | null = null;
  private vistaLista = false;
  private destruido = false;
  private turno = 0;
  private anchoDibujado = 0;
  private altoDibujado = 0;
  private temporizador: any = null;

  constructor(private gpxService: GpxAnimationService, private cdr: ChangeDetectorRef) {}

  ngAfterViewInit(): void {
    this.vistaLista = true;
    if (typeof ResizeObserver !== 'undefined') {
      this.observador = new ResizeObserver(() => {
        const el = this.contenedor.nativeElement;
        const cambioGrande =
          Math.abs(el.clientWidth - this.anchoDibujado) > this.anchoDibujado * 0.08 ||
          Math.abs(el.clientHeight - this.altoDibujado) > this.altoDibujado * 0.08;
        if (cambioGrande) this.programarDibujo();
      });
      this.observador.observe(this.contenedor.nativeElement);
    }
    this.programarDibujo();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (this.vistaLista && (changes['trackGpx'] || changes['fullPage'] || changes['transportMode'])) {
      this.imagen = null;
      this.programarDibujo();
    }
  }

  ngOnDestroy(): void {
    this.destruido = true;
    clearTimeout(this.temporizador);
    this.observador?.disconnect();
  }

  private programarDibujo(): void {
    clearTimeout(this.temporizador);
    this.temporizador = setTimeout(() => this.dibujar(), 60);
  }

  private async dibujar(): Promise<void> {
    if (!this.trackGpx || this.destruido) return;
    const turno = ++this.turno;

    let puntos: GpxPoint[] = [];
    try {
      puntos = (this.gpxService.parseGpx(this.trackGpx) || []).filter(
        p => Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) < 85
      );
    } catch (e) {
      console.warn('⚠️ [MiniMapaGpx] GPX no válido:', e);
    }
    if (puntos.length === 0) return;

    const el = this.contenedor.nativeElement;
    const ancho = Math.round(el.clientWidth) || (this.fullPage ? 420 : 320);
    const alto = Math.round(el.clientHeight) || (this.fullPage ? 320 : 220);
    this.anchoDibujado = ancho;
    this.altoDibujado = alto;

    const primero = puntos[0];
    const ultimo = puntos[puntos.length - 1];
    const clave = [this.trackGpx.length, puntos.length, primero.lat, primero.lng, ultimo.lat, ultimo.lng,
      this.transportMode, ancho, alto].join('_');

    const guardada = MiniMapaGpxComponent.cache.get(clave);
    if (guardada) {
      this.publicar(guardada, false);
      return;
    }

    const resultado = await this.componer(puntos, ancho, alto);
    if (this.destruido || turno !== this.turno || !resultado) return;
    // Si faltó el callejero no se guarda, para volver a intentarlo la próxima vez
    if (!resultado.sinCallejero) MiniMapaGpxComponent.cache.set(clave, resultado.url);
    this.publicar(resultado.url, resultado.sinCallejero);
  }

  private publicar(url: string, sinCallejero: boolean): void {
    this.imagen = url;
    this.sinCallejero = sinCallejero;
    if (!this.destruido) this.cdr.detectChanges();
  }

  /** Proyección Web Mercator (la misma que usan las teselas) en píxeles del mundo para un zoom. */
  private proyectar(lat: number, lng: number, zoom: number): { x: number; y: number } {
    const escala = 256 * Math.pow(2, zoom);
    const rad = (lat * Math.PI) / 180;
    return {
      x: ((lng + 180) / 360) * escala,
      y: ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * escala
    };
  }

  private async componer(puntos: GpxPoint[], ancho: number, alto: number): Promise<{ url: string; sinCallejero: boolean } | null> {
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    for (const p of puntos) {
      minLat = Math.min(minLat, p.lat);
      maxLat = Math.max(maxLat, p.lat);
      minLng = Math.min(minLng, p.lng);
      maxLng = Math.max(maxLng, p.lng);
    }

    // Margen para que ni la línea ni los marcadores toquen el borde (abajo va la distancia)
    const margenLado = Math.min(32, ancho * 0.1);
    const margenArriba = Math.min(32, alto * 0.12);
    const margenAbajo = Math.min(46, alto * 0.16);
    const utilAncho = Math.max(20, ancho - margenLado * 2);
    const utilAlto = Math.max(20, alto - margenArriba - margenAbajo);

    // Mayor zoom en el que TODO el recorrido cabe dentro del hueco útil
    let zoom = 18;
    for (; zoom > 1; zoom--) {
      const a = this.proyectar(maxLat, minLng, zoom);
      const b = this.proyectar(minLat, maxLng, zoom);
      if (b.x - a.x <= utilAncho && b.y - a.y <= utilAlto) break;
    }

    const supIzq = this.proyectar(maxLat, minLng, zoom);
    const infDer = this.proyectar(minLat, maxLng, zoom);
    const origenX = (supIzq.x + infDer.x) / 2 - (margenLado + utilAncho / 2);
    const origenY = (supIzq.y + infDer.y) / 2 - (margenArriba + utilAlto / 2);

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(ancho * dpr);
    canvas.height = Math.round(alto * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#f4ebd8';
    ctx.fillRect(0, 0, ancho, alto);

    // Teselas que cubren el hueco
    const maxTesela = Math.pow(2, zoom);
    const peticiones: Promise<boolean>[] = [];
    for (let tx = Math.floor(origenX / 256); tx <= Math.floor((origenX + ancho) / 256); tx++) {
      for (let ty = Math.floor(origenY / 256); ty <= Math.floor((origenY + alto) / 256); ty++) {
        if (ty < 0 || ty >= maxTesela) continue;
        const x = ((tx % maxTesela) + maxTesela) % maxTesela;
        const url = `https://tile.openstreetmap.org/${zoom}/${x}/${ty}.png`;
        peticiones.push(
          this.cargarTesela(url).then(img => {
            if (!img) return false;
            ctx.drawImage(img, Math.floor(tx * 256 - origenX), Math.floor(ty * 256 - origenY), 257, 257);
            return true;
          })
        );
      }
    }
    const cargadas = await Promise.all(peticiones);
    const sinCallejero = !cargadas.some(Boolean);

    // Recorrido: halo blanco + color según el transporte
    const trazar = (color: string, grosor: number) => {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = grosor;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      puntos.forEach((p, i) => {
        const pt = this.proyectar(p.lat, p.lng, zoom);
        if (i === 0) ctx.moveTo(pt.x - origenX, pt.y - origenY);
        else ctx.lineTo(pt.x - origenX, pt.y - origenY);
      });
      ctx.stroke();
    };
    trazar('rgba(255, 255, 255, 0.95)', 7.5);
    trazar(this.obtenerColorTransporte(), 4.2);

    const marcar = (p: GpxPoint, color: string) => {
      const pt = this.proyectar(p.lat, p.lng, zoom);
      ctx.beginPath();
      ctx.arc(pt.x - origenX, pt.y - origenY, 6.5, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    };
    marcar(puntos[0], '#16a34a');
    marcar(puntos[puntos.length - 1], '#dc2626');

    if (!sinCallejero) {
      // Atribución obligatoria de OpenStreetMap
      ctx.font = '10px sans-serif';
      const texto = '© OpenStreetMap';
      const w = ctx.measureText(texto).width + 8;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
      ctx.fillRect(0, alto - 15, w, 15);
      ctx.fillStyle = '#333333';
      ctx.fillText(texto, 4, alto - 4);
    }

    return { url: canvas.toDataURL('image/jpeg', 0.9), sinCallejero };
  }

  private cargarTesela(url: string): Promise<HTMLImageElement | null> {
    return new Promise(resolve => {
      const img = new Image();
      const limite = setTimeout(() => resolve(null), 7000);
      img.crossOrigin = 'anonymous';
      img.onload = () => { clearTimeout(limite); resolve(img); };
      img.onerror = () => { clearTimeout(limite); resolve(null); };
      img.src = url;
    });
  }

  private obtenerColorTransporte(): string {
    const m = (this.transportMode || '').toLowerCase();
    if (m.includes('walk') || m.includes('andando') || m.includes('pie') || m.includes('caminar')) return '#10b981';
    if (m.includes('boat') || m.includes('barco') || m.includes('ferry')) return '#06b6d4';
    if (m.includes('plane') || m.includes('avion') || m.includes('vuelo')) return '#a855f7';
    if (m.includes('train') || m.includes('tren')) return '#f59e0b';
    if (m.includes('bicycle') || m.includes('bici') || m.includes('bike')) return '#84cc16';
    return '#dc2626';
  }

  getTransportIcon(): string {
    const m = (this.transportMode || '').toLowerCase();
    if (m.includes('walk') || m.includes('andando') || m.includes('pie') || m.includes('caminar')) return '🚶';
    if (m.includes('boat') || m.includes('barco') || m.includes('ferry')) return '🚢';
    if (m.includes('plane') || m.includes('avion') || m.includes('vuelo')) return '✈️';
    if (m.includes('train') || m.includes('tren')) return '🚆';
    if (m.includes('bicycle') || m.includes('bici') || m.includes('bike')) return '🚴';
    return '🚗';
  }
}
