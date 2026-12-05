import { Component, OnInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef, NgZone, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { ArchivoService } from '../../servicios/archivo.service';
import { ActividadService } from '../../servicios/actividades.service';
import { ItinerarioService } from '../../servicios/itinerario.service';
import { Actividad } from '../../modelos/actividad.model';
import { Itinerario } from '../../modelos/itinerario.model';
import { forkJoin, firstValueFrom } from 'rxjs';
import { Archivo } from '../../modelos/archivo';
import { ArchivoAsociado, ArchivoEncontrado } from '../../modelos/archivo-asociado.model';
import { HttpClient, HttpClientModule } from '@angular/common/http';
import { environment } from '../../../environments/environment';
import { take } from 'rxjs/operators';

// Nuevos componentes
import { ArchivoThumbnailComponent } from '../../componentes/compartidos/archivo-thumbnail/archivo-thumbnail.component';
import { ArchivoActividadCardComponent } from './componentes/archivo-actividad-card/archivo-actividad-card.component';
import { TranscripcionModalComponent } from './componentes/transcripcion-modal/transcripcion-modal.component';
// Panel de datos de AudioPhoto (solo aparece en actividades importadas con el puente)
import { DatosAudiophotoComponent } from './datos-audiophoto/datos-audiophoto.component';


@Component({
  selector: 'app-archivos',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    HttpClientModule,
    DatosAudiophotoComponent,
    FormsModule,
    ArchivoActividadCardComponent,
    TranscripcionModalComponent
  ],
  templateUrl: './archivos-actividades-itinerario.component.html',
  styleUrls: ['./archivos-actividades-itinerario.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ArchivosComponent implements OnInit, OnDestroy {
  archivos: Archivo[] = [];
  actividadId = 0;
  viajePrevistoId = 0;
  itinerarioId = 0;
  archivoSeleccionado: Archivo | null = null;
  urlsArchivos: { [key: number]: string } = {};
  estadoCarga: { [key: number]: 'cargando' | 'listo' | 'error' } = {};
  targetScrollId: number | null = null;
  // Vista por defecto: galería (más visual). Se recuerda la última elegida.
  modoGaleria = (() => {
    try { return localStorage.getItem('archivos_vista') !== 'lista'; } catch { return true; }
  })();
  filtroSoloSeleccionadasVideo = false; // 🎬 Filtro para ver únicamente fotos seleccionadas para vídeo
  actividad: Actividad | null = null; // ✨ Cabecera estilo Airbnb
  itinerario: Itinerario | null = null; // ✨ Cabecera estilo Airbnb

  // 📍 Modo Asignación de Localización por Proximidad Temporal
  modoAsignandoLocalizacion = false;
  cambiosLocalizacionPendientes: {
    archivoId: number;
    nombreArchivo: string;
    horaCaptura?: string;
    fechaCreacion?: string;
    geoOriginal?: string;
    geoPropuesta: string;
    fotoReferenciaNombre: string;
    diferenciaMinutos: number;
  }[] = [];
  guardandoLocalizacion = false;

  // 📋 Modo Importar / Asignar Descripciones (JSON) con Previsualización y Rollback
  mostrarModalImportarDescripciones = false;
  jsonDescripcionesInput = '';
  elementosDetectadosJson: { id?: number; nombreArchivo?: string; descripcion: string }[] = [];
  errorJsonDescripciones = '';
  modoAsignandoDescripciones = false;
  cambiosDescripcionesPendientes: {
    archivoId: number;
    nombreArchivo: string;
    descOriginal?: string;
    descPropuesta: string;
  }[] = [];
  guardandoDescripciones = false;

  // ✨ Modo Análisis Visual con IA (Gemini Vision + SSE)
  mostrarModalAnalisisIA = false;
  analizandoConIA = false;
  modoAnalisisIA: 'testigo' | 'batch_total' = 'batch_total';
  contextoViajeros = '';
  grabandoVozViajeros = false;
  soportaVozViajeros = true;
  recognitionViajeros: any = null;
  mensajeErrorVozViajeros = '';
  textoEnTiempoRealViajeros = '';
  private timeoutVozViajeros: any = null;
  apiKeyGeminiInput = '';
  jobIdIA = '';
  progresoIA = 0;
  clusterActualIA = 0;
  totalClustersIA = 0;
  totalGeneradosIA = 0;
  estadoTextoIA = '';
  errorAnalisisIA = '';
  eventSourceIA: EventSource | null = null;
  itemsRecientesIA: { id?: number; nombreArchivo?: string; descripcion: string }[] = [];

  // ✨ NUEVAS PROPIEDADES PARA GPX INDIVIDUAL
  mostrarModalGPXIndividual = false;
  mapaGPXIndividual: any = null;
  coordenadasGPXIndividual: any[] = [];

  // ✨ PROPIEDADES PARA BÚSQUEDA EN AUDIOPHOTOAPP
  mostrarModalBusquedaAudio = false;
  archivosEncontradosAudio: ArchivoEncontrado[] = [];
  archivoActualBusqueda: Archivo | null = null;
  nombreBaseBusqueda = '';

  // ✨ PROPIEDADES PARA TRANSCRIPCIÓN
  mostrarModalTranscripcion = false;
  transcripcionResult: string = '';
  archivoATranscribir: Archivo | null = null;
  estaTranscribiendo = false;

  // Cache de direcciones para evitar llamadas repetidas a la API
  direccionesCache: { [key: string]: string } = {};

  // Control de rate limiting para Nominatim
  private nominatimQueue: Promise<any> = Promise.resolve();
  private readonly NOMINATIM_DELAY = 2000; // 2 segundos entre peticiones (rate limiting estricto)



  constructor(
    private archivoService: ArchivoService,
    private actividadService: ActividadService,  // ✨ NUEVO
    private itinerarioService: ItinerarioService,  // ✨ NUEVO
    private route: ActivatedRoute,
    private router: Router,
    private cdr: ChangeDetectorRef,
    private ngZone: NgZone,
    private http: HttpClient
  ) { }


  ngOnInit(): void {
    const params = this.route.snapshot.paramMap;

    this.viajePrevistoId = Number(params.get('viajePrevistoId')) || 0;
    this.itinerarioId = Number(params.get('itinerarioId')) || 0;

    // Escuchar queryParams para capturar el scrollId si regresamos de editar
    this.route.queryParams.subscribe(queryParams => {
      if (queryParams['scrollId']) {
        this.targetScrollId = Number(queryParams['scrollId']);
      }
    });

    const actividadIdParam = params.get('actividadId');
    if (actividadIdParam) {
      this.actividadId = Number(actividadIdParam);
      this.cargarDetallesCabecera();
      this.cargarArchivos();
    } else {
      console.error('actividadId no proporcionado en la ruta');
      this.archivos = [];
    }
  }

  ngAfterViewChecked(): void {
    this.archivos.forEach(archivo => {
      console.log(`Vista actualizada - Archivo ${archivo.id}, archivosAsociados:`, archivo.archivosAsociados);
    });
  }


  cargarArchivos(): void {
    this.archivoService.getArchivosPorActividad(this.actividadId).subscribe({
      next: archivos => {
        this.archivos = (archivos ?? []).sort((a, b) => {
          const getTimestamp = (fechaCreacion?: string, horaCaptura?: string): number => {
            if (!fechaCreacion) return Number.MAX_SAFE_INTEGER;
            const fecha = new Date(fechaCreacion);
            if (horaCaptura) {
              const [horas, minutos] = horaCaptura.split(':').map(Number);
              if (!isNaN(horas) && !isNaN(minutos)) {
                fecha.setHours(horas, minutos, 0, 0);
              }
            }
            return fecha.getTime();
          };

          const timestampA = getTimestamp(a.fechaCreacion, a.horaCaptura);
          const timestampB = getTimestamp(b.fechaCreacion, b.horaCaptura);

          return timestampA - timestampB;
        });

        // Cargar archivos asociados para cada archivo
        this.cargarArchivosAsociados();

        this.preGenerarUrlsAsincrono();

        // ✨ NUEVO: Cargar direcciones progresivamente
        this.cargarDireccionesProgresivamente();

        this.cdr.detectChanges();
        this.scrollToTargetElement();
      },
      error: err => {
        console.error('Error cargando archivos:', err);
        this.archivos = [];
        this.cdr.detectChanges();
      }
    });
  }

  // ==========================================
  // 🎬 MÉTODOS DE SELECCIÓN MULTIMEDIA PARA VÍDEO Y RECORRIDO (FOTOS, VÍDEOS Y AUDIOS)
  // ==========================================

  esArchivoMultimedia(a: Archivo): boolean {
    if (!a) return false;
    const t = (a.tipo || '').toLowerCase();
    if (t === 'foto' || t === 'imagen' || t === 'video' || t === 'audio') return true;
    const ext = (a.nombreArchivo || '').split('.').pop()?.toLowerCase() || '';
    return ['jpg', 'jpeg', 'png', 'gif', 'webp', 'mp4', 'mov', 'avi', 'mkv', 'webm', 'mp3', 'wav', 'm4a', 'aac', 'ogg'].includes(ext);
  }

  get totalArchivosMultimedia(): number {
    return (this.archivos || []).filter(a => this.esArchivoMultimedia(a)).length;
  }

  get totalFotos(): number {
    return this.totalArchivosMultimedia;
  }

  get totalFotosSeleccionadasVideo(): number {
    return (this.archivos || []).filter(a => {
      return this.esArchivoMultimedia(a) && (Number(a.seleccionado_video) === 1 || (a as any).seleccionado_video === true);
    }).length;
  }

  get archivosMostrados(): Archivo[] {
    if (!this.filtroSoloSeleccionadasVideo) {
      return this.archivos;
    }
    return (this.archivos || []).filter(a => {
      return this.esArchivoMultimedia(a) && (Number(a.seleccionado_video) === 1 || (a as any).seleccionado_video === true);
    });
  }

  toggleFiltroSoloVideo(): void {
    this.filtroSoloSeleccionadasVideo = !this.filtroSoloSeleccionadasVideo;
    this.cdr.markForCheck();
  }

  onToggleSeleccionVideo(archivo: Archivo): void {
    const estadoActual = Number(archivo.seleccionado_video) === 1 || (archivo as any).seleccionado_video === true ? 1 : 0;
    const nuevoEstado: 0 | 1 = estadoActual === 1 ? 0 : 1;

    // Actualización optimista inmediata en memoria
    archivo.seleccionado_video = nuevoEstado;
    this.cdr.markForCheck();

    this.archivoService.toggleSeleccionVideo(archivo.id).subscribe({
      next: (res) => {
        archivo.seleccionado_video = res.seleccionado_video;
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error('❌ Error al alternar selección para vídeo:', err);
        archivo.seleccionado_video = estadoActual;
        this.cdr.markForCheck();
      }
    });
  }

  seleccionarTodasParaVideo(seleccionar: boolean): void {
    const multimedia = (this.archivos || []).filter(a => this.esArchivoMultimedia(a));
    if (multimedia.length === 0) return;

    const ids = multimedia.map(f => f.id);
    const estado: 0 | 1 = seleccionar ? 1 : 0;

    // Actualización optimista inmediata
    multimedia.forEach(f => f.seleccionado_video = estado);
    this.cdr.markForCheck();

    this.archivoService.batchSeleccionVideo(ids, estado).subscribe({
      next: () => {
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error('❌ Error al actualizar en lote la selección de vídeo:', err);
        this.cargarArchivos();
      }
    });
  }

  private preGenerarUrlsAsincrono(): void {
    requestAnimationFrame(() => {
      this.archivos.forEach(archivo => {
        this.estadoCarga[archivo.id] = 'cargando';
        this.getFileUrl(archivo);

        if (this.esArchivoMultimedia(archivo) && environment.apiUrl.includes('ngrok')) {
          setTimeout(() => {
            this.verificarYCargarUrl(archivo);
          }, archivo.id * 100);
        } else {
          this.estadoCarga[archivo.id] = 'listo';
        }
      });
      this.cdr.detectChanges();
    });
  }

  private async verificarYCargarUrl(archivo: Archivo): Promise<void> {
    try {
      const urlSimple = this.urlsArchivos[archivo.id];
      const esAccesible = await this.verificarUrl(urlSimple);

      if (esAccesible) {
        this.estadoCarga[archivo.id] = 'listo';
      } else {
        const blobUrl = await this.archivoService.obtenerArchivoConHeaders(archivo);
        this.urlsArchivos[archivo.id] = blobUrl;
        this.estadoCarga[archivo.id] = 'listo';
      }
    } catch (error) {
      console.warn(`No se pudo optimizar carga para archivo ${archivo.id}:`, error);
      this.estadoCarga[archivo.id] = 'error';
    }

    this.cdr.detectChanges();
  }

  private verificarUrl(url: string): Promise<boolean> {
    return new Promise(resolve => {
      const img = new Image();
      const timeout = setTimeout(() => {
        resolve(false);
      }, 2000);

      img.onload = () => {
        clearTimeout(timeout);
        resolve(true);
      };

      img.onerror = () => {
        clearTimeout(timeout);
        resolve(false);
      };

      img.src = url;
    });
  }

  // ✨ NUEVO: Convertir coordenadas a dirección legible
  async obtenerDireccion(geolocalizacion: string): Promise<string> {
    if (!geolocalizacion || geolocalizacion === 'No disponible') {
      return 'No disponible';
    }

    if (this.direccionesCache[geolocalizacion]) {
      return this.direccionesCache[geolocalizacion];
    }

    try {
      let lat: number, lon: number;

      if (geolocalizacion.includes('{')) {
        const coords = JSON.parse(geolocalizacion);

        // ✅ CORRECCIÓN: Usar directamente las coordenadas sin modificarlas
        lat = coords.latitud ?? coords.latitude;
        lon = coords.longitud ?? coords.longitude;

        // ✅ Las coordenadas ya vienen con el signo correcto desde el selector de ubicación
        // NO necesitamos aplicar ninguna transformación adicional

        console.log('[GEOCODING] Coordenadas a geocodificar:', { lat, lon, original: coords });
      } else if (geolocalizacion.includes(',')) {
        [lat, lon] = geolocalizacion.split(',').map(parseFloat);
      } else {
        return 'Formato inválido';
      }

      if (isNaN(lat) || isNaN(lon)) return 'Coordenadas inválidas';

      // Añadir a la cola de rate limiting
      this.nominatimQueue = this.nominatimQueue.then(() =>
        new Promise(resolve => setTimeout(resolve, this.NOMINATIM_DELAY))
      );

      await this.nominatimQueue;

      const url = `${environment.apiUrl}/api/geocodificacion/reverse?lat=${lat}&lon=${lon}&zoom=18&addressdetails=1`;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);

      let res;
      try {
        res = await fetch(url, {
          headers: {
            'Accept': 'application/json'
          },
          signal: controller.signal
        });

        clearTimeout(timeoutId);
      } catch (fetchError: any) {
        clearTimeout(timeoutId);

        if (fetchError.name === 'AbortError') {
          console.warn(`⏱️ Timeout obteniendo dirección para ${lat.toFixed(5)}, ${lon.toFixed(5)}`);
          const fallback = `${lat.toFixed(5)}°, ${lon.toFixed(5)}°`;
          this.direccionesCache[geolocalizacion] = fallback;
          return fallback;
        }

        throw fetchError;
      }

      if (!res.ok) {
        console.warn(`❌ Error HTTP ${res.status} para coordenadas ${lat.toFixed(5)}, ${lon.toFixed(5)}`);
        const fallback = `${lat.toFixed(5)}°, ${lon.toFixed(5)}°`;
        this.direccionesCache[geolocalizacion] = fallback;
        return fallback;
      }

      const data = await res.json();
      if (!data || data.error) {
        const fallback = `${lat.toFixed(5)}°, ${lon.toFixed(5)}°`;
        this.direccionesCache[geolocalizacion] = fallback;
        return fallback;
      }

      const addr = data.address || {};
      let direccion =
        [addr.road, addr.house_number, addr.suburb, addr.city || addr.town || addr.village, addr.state, addr.country]
          .filter(Boolean)
          .join(', ');

      if (!direccion && data.display_name) direccion = data.display_name;
      if (!direccion) direccion = `${lat.toFixed(5)}°, ${lon.toFixed(5)}°`;

      this.direccionesCache[geolocalizacion] = direccion;
      console.log('[GEOCODING] Dirección obtenida:', direccion);
      return direccion;
    } catch (e: any) {
      console.error('Error obteniendo dirección:', e);

      try {
        const coords = JSON.parse(geolocalizacion);
        const fallback = `${coords.latitud.toFixed(5)}°, ${coords.longitud.toFixed(5)}°`;
        this.direccionesCache[geolocalizacion] = fallback;
        return fallback;
      } catch {
        return 'Ubicación no disponible';
      }
    }
  }



  // ✨ MODIFICADO: Obtener dirección de forma síncrona del cache
  // ✨ MODIFICADO: Obtener dirección de forma síncrona del cache
  getDireccionDisplay(archivo: Archivo): string {
    const geo = archivo.geolocalizacion;

    // Validar que existe la geolocalización
    if (!geo) {
      return 'No disponible';
    }

    // Si ya está en caché, devolverla
    if (this.direccionesCache[geo]) {
      return this.direccionesCache[geo];
    }

    // Mostrar coordenadas mientras se carga la dirección
    try {
      const coords = JSON.parse(geo);
      return `${coords.latitud.toFixed(5)}°, ${coords.longitud.toFixed(5)}° (cargando...)`;
    } catch {
      return 'Cargando ubicación...';
    }
  }

  /** Abre el visor a pantalla completa (fotos, vídeos y audios) sin salir de la página. */
  abrirModal(archivo: Archivo): void {
    this.archivoSeleccionado = archivo;
    this.resetVisor(true);
    document.body.style.overflow = 'hidden';
    this.cdr.detectChanges();
  }

  cerrarModal(): void {
    this.archivoSeleccionado = null;
    this.resetVisor(true);
    document.body.style.overflow = 'auto';
    this.cdr.detectChanges();
  }

  // ─── Zoom, rotación y mejora de foto en el visor ──────────────────────────
  readonly ZOOM_MIN = 1;
  readonly ZOOM_MAX = 8;
  visorZoom = 1;
  visorRotacion = 0;
  visorEspejo = false;
  visorPanX = 0;
  visorPanY = 0;
  visorBrillo = 100;
  visorContraste = 100;
  visorSaturacion = 100;
  panelMejoraAbierto = false;
  visorArrastrando = false;

  private punteros = new Map<number, { x: number; y: number }>();
  private distanciaPinch = 0;
  private huboMultitoque = false;

  /** Reduce la foto cuando, al girarla 90°, sobresaldría del espacio disponible. */
  private visorAjusteGiro = 1;

  get transformImagen(): string {
    const z = this.visorZoom * this.visorAjusteGiro;
    const sx = this.visorEspejo ? -z : z;
    return `translate(${this.visorPanX}px, ${this.visorPanY}px) rotate(${this.visorRotacion}deg) scale(${sx}, ${z})`;
  }

  private calcularAjusteGiro(): void {
    const giroVertical = Math.abs(this.visorRotacion / 90) % 2 === 1;
    this.visorAjusteGiro = 1;
    if (!giroVertical) return;
    const caja = document.querySelector('.visor-media.es-foto') as HTMLElement | null;
    const img = caja?.querySelector('img') as HTMLImageElement | null;
    if (!caja || !img || !img.naturalWidth) return;
    const cw = caja.clientWidth;
    const ch = caja.clientHeight;
    const fit = Math.min(cw / img.naturalWidth, ch / img.naturalHeight, 1e6);
    const dw = img.naturalWidth * fit;
    const dh = img.naturalHeight * fit;
    this.visorAjusteGiro = Math.min(1, cw / dh, ch / dw);
  }

  get filtroImagen(): string {
    return `brightness(${this.visorBrillo}%) contrast(${this.visorContraste}%) saturate(${this.visorSaturacion}%)`;
  }

  get hayAjustesDeMejora(): boolean {
    return this.visorBrillo !== 100 || this.visorContraste !== 100 || this.visorSaturacion !== 100;
  }

  get esFotoVisor(): boolean {
    const t = this.archivoSeleccionado?.tipo as string | undefined;
    return t === 'foto' || t === 'imagen';
  }

  /** Vuelve a la vista inicial. Con `todo` también quita los ajustes de mejora. */
  resetVisor(todo = false): void {
    this.visorZoom = 1;
    this.visorRotacion = 0;
    this.visorAjusteGiro = 1;
    this.visorEspejo = false;
    this.visorPanX = 0;
    this.visorPanY = 0;
    this.punteros.clear();
    this.visorArrastrando = false;
    this.visorRecorte = { x: 0, y: 0, w: 1, h: 1 };
    this.modoRecorte = false;
    this.proporcionRecorte = null;
    this.cajaRecorte = null;
    if (todo) {
      this.visorBrillo = 100;
      this.visorContraste = 100;
      this.visorSaturacion = 100;
      this.panelMejoraAbierto = false;
      this.confirmandoReemplazo = false;
      this.comparandoOriginal = false;
    }
  }

  private fijarZoom(z: number): void {
    this.visorZoom = Math.min(this.ZOOM_MAX, Math.max(this.ZOOM_MIN, z));
    if (this.visorZoom === 1) {
      this.visorPanX = 0;
      this.visorPanY = 0;
    }
  }

  zoomVisor(factor: number): void {
    if (this.modoRecorte) return; // el recuadro se mide sobre la foto entera
    this.fijarZoom(this.visorZoom * factor);
    this.cdr.markForCheck();
  }

  rotarVisor(grados: 90 | -90): void {
    // El recorte está en coordenadas de la foto final: gira con ella.
    this.transformarRecorte(grados === 90 ? (u, v) => [1 - v, u] : (u, v) => [v, 1 - u]);
    this.visorRotacion += grados;
    this.calcularAjusteGiro();
    this.visorPanX = 0;
    this.visorPanY = 0;
    this.cdr.markForCheck();
    if (this.modoRecorte) this.programarMedidaRecorte();
  }

  espejoVisor(): void {
    // El volteo es horizontal en la foto original: en la final es vertical si está girada 90°/270°.
    this.transformarRecorte(this.giroNormalizado % 180 === 0 ? (u, v) => [1 - u, v] : (u, v) => [u, 1 - v]);
    this.visorEspejo = !this.visorEspejo;
    this.cdr.markForCheck();
    if (this.modoRecorte) this.programarMedidaRecorte();
  }

  /** Mide la foto ya colocada (y otra vez tras la animación del giro, si la hay). */
  private programarMedidaRecorte(): void {
    requestAnimationFrame(() => this.medirCajaRecorte());
    setTimeout(() => this.medirCajaRecorte(), 350);
  }

  // ─── Recorte ──────────────────────────────────────────────────────────────
  /** Recorte en coordenadas 0–1 de la foto ya girada y volteada (como se ve y como se guarda). */
  visorRecorte = { x: 0, y: 0, w: 1, h: 1 };
  modoRecorte = false;
  /** Proporción ancho/alto en píxeles (null = libre). */
  proporcionRecorte: number | null = null;
  /** Posición en pantalla de la foto completa mientras se recorta. */
  cajaRecorte: { left: number; top: number; width: number; height: number } | null = null;
  readonly proporcionesRecorte: { nombre: string; valor: number | null }[] = [
    { nombre: 'Libre', valor: null },
    { nombre: '1:1', valor: 1 },
    { nombre: '4:3', valor: 4 / 3 },
    { nombre: '3:4', valor: 3 / 4 },
    { nombre: '16:9', valor: 16 / 9 },
  ];
  private arrastreRecorte: { modo: string; px: number; py: number; inicio: { x: number; y: number; w: number; h: number } } | null = null;
  private readonly RECORTE_MIN = 0.05;

  get hayRecorte(): boolean {
    const r = this.visorRecorte;
    return r.x > 0.001 || r.y > 0.001 || r.w < 0.999 || r.h < 0.999;
  }

  private get giroNormalizado(): number {
    return ((this.visorRotacion % 360) + 360) % 360;
  }

  private transformarRecorte(fn: (u: number, v: number) => [number, number]): void {
    if (!this.hayRecorte) return;
    const r = this.visorRecorte;
    const [a1, b1] = fn(r.x, r.y);
    const [a2, b2] = fn(r.x + r.w, r.y + r.h);
    this.visorRecorte = { x: Math.min(a1, a2), y: Math.min(b1, b2), w: Math.abs(a2 - a1), h: Math.abs(b2 - b1) };
  }

  /** Recorte visto en la imagen sin transformar (para clip-path, que va antes del giro). */
  get clipRecorte(): string {
    if (this.modoRecorte || this.comparandoOriginal || !this.hayRecorte) return 'none';
    const rot = this.giroNormalizado;
    const aLocal = (u: number, v: number): [number, number] => {
      let a: number, b: number;
      if (rot === 90) { a = v; b = 1 - u; }
      else if (rot === 180) { a = 1 - u; b = 1 - v; }
      else if (rot === 270) { a = 1 - v; b = u; }
      else { a = u; b = v; }
      return [this.visorEspejo ? 1 - a : a, b];
    };
    const r = this.visorRecorte;
    const [a1, b1] = aLocal(r.x, r.y);
    const [a2, b2] = aLocal(r.x + r.w, r.y + r.h);
    // La foto va con object-fit: contain; el inset se mide sobre la caja del <img>, no sobre la foto.
    const c = this.contenidoImg();
    if (!c) return 'none';
    const px = (n: number) => `${n.toFixed(1)}px`;
    const izq = c.ox + Math.min(a1, a2) * c.dw, der = c.ox + Math.max(a1, a2) * c.dw;
    const arr = c.oy + Math.min(b1, b2) * c.dh, aba = c.oy + Math.max(b1, b2) * c.dh;
    return `inset(${px(arr)} ${px(c.cw - der)} ${px(c.ch - aba)} ${px(izq)})`;
  }

  private observadorImg: ResizeObserver | null = null;
  private imgObservada: HTMLImageElement | null = null;

  /** Si la caja de la foto cambia de tamaño (barras que aparecen, ventana), se recalcula el recorte. */
  private vigilarTamanoImg(img: HTMLImageElement): void {
    if (this.imgObservada === img || typeof ResizeObserver === 'undefined') return;
    this.observadorImg?.disconnect();
    this.imgObservada = img;
    this.observadorImg = new ResizeObserver(() => {
      this.medirCajaRecorte();
      this.cdr.detectChanges();
    });
    this.observadorImg.observe(img);
  }

  /** Zona que ocupa la foto dentro de la caja del <img> (sin transformar). */
  private contenidoImg(): { cw: number; ch: number; dw: number; dh: number; ox: number; oy: number } | null {
    const img = document.querySelector('.visor-media.es-foto img') as HTMLImageElement | null;
    if (!img || !img.naturalWidth || !img.offsetWidth) return null;
    this.vigilarTamanoImg(img);
    const cw = img.offsetWidth, ch = img.offsetHeight;
    const f = Math.min(cw / img.naturalWidth, ch / img.naturalHeight);
    const dw = img.naturalWidth * f, dh = img.naturalHeight * f;
    return { cw, ch, dw, dh, ox: (cw - dw) / 2, oy: (ch - dh) / 2 };
  }

  alternarRecorte(): void {
    if (this.modoRecorte) {
      this.terminarRecorte();
      return;
    }
    this.panelMejoraAbierto = false;
    this.fijarZoom(1);
    this.visorPanX = 0;
    this.visorPanY = 0;
    this.modoRecorte = true;
    this.cdr.detectChanges();
    this.programarMedidaRecorte();
  }

  /** "Listo": sale del recorte y muestra el panel para guardar. */
  aceptarRecorte(): void {
    this.terminarRecorte();
    if (this.hayCambiosGuardables) this.panelMejoraAbierto = true;
  }

  terminarRecorte(): void {
    this.modoRecorte = false;
    this.cajaRecorte = null;
    this.arrastreRecorte = null;
    this.cdr.markForCheck();
  }

  quitarRecorte(): void {
    this.visorRecorte = { x: 0, y: 0, w: 1, h: 1 };
    this.proporcionRecorte = null;
    this.cdr.markForCheck();
  }

  @HostListener('window:resize')
  medirCajaRecorte(): void {
    if (!this.modoRecorte) return;
    const img = document.querySelector('.visor-media.es-foto img') as HTMLImageElement | null;
    const c = this.contenidoImg();
    if (!img || !c) return;
    // Centro de la caja girada + tamaño de la foto visible (girada si toca)
    const r = img.getBoundingClientRect();
    const vertical = this.giroNormalizado % 180 !== 0;
    const s = this.visorZoom * this.visorAjusteGiro;
    const width = (vertical ? c.dh : c.dw) * s;
    const height = (vertical ? c.dw : c.dh) * s;
    this.cajaRecorte = {
      left: r.left + r.width / 2 - width / 2,
      top: r.top + r.height / 2 - height / 2,
      width,
      height,
    };
    this.cdr.markForCheck();
  }

  /** Relación entre una unidad horizontal y una vertical del recorte, para mantener la proporción en píxeles. */
  private factorProporcion(p: number): number {
    const c = this.cajaRecorte;
    return c && c.height > 0 ? c.width / (c.height * p) : 1 / p;
  }

  elegirProporcion(p: number | null): void {
    this.proporcionRecorte = p;
    if (p) {
      // El mayor recuadro centrado con esa proporción
      const k = this.factorProporcion(p);
      let w = 1, h = k;
      if (h > 1) { h = 1; w = 1 / k; }
      this.visorRecorte = { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
    }
    this.cdr.markForCheck();
  }

  iniciarRecorte(ev: PointerEvent, modo: string): void {
    ev.stopPropagation();
    ev.preventDefault();
    (ev.currentTarget as HTMLElement).setPointerCapture?.(ev.pointerId);
    this.arrastreRecorte = { modo, px: ev.clientX, py: ev.clientY, inicio: { ...this.visorRecorte } };
  }

  moverRecorte(ev: PointerEvent): void {
    const a = this.arrastreRecorte;
    const c = this.cajaRecorte;
    if (!a || !c) return;
    ev.preventDefault();
    const dx = (ev.clientX - a.px) / c.width;
    const dy = (ev.clientY - a.py) / c.height;
    const s = a.inicio;
    const lim = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

    if (a.modo === 'mover') {
      this.visorRecorte = { ...s, x: lim(s.x + dx, 0, 1 - s.w), y: lim(s.y + dy, 0, 1 - s.h) };
    } else {
      let izq = s.x, der = s.x + s.w, arr = s.y, aba = s.y + s.h;
      if (a.modo.includes('w')) izq = lim(s.x + dx, 0, der - this.RECORTE_MIN);
      if (a.modo.includes('e')) der = lim(der + dx, izq + this.RECORTE_MIN, 1);
      if (a.modo.includes('n')) arr = lim(s.y + dy, 0, aba - this.RECORTE_MIN);
      if (a.modo.includes('s')) aba = lim(aba + dy, arr + this.RECORTE_MIN, 1);
      if (this.proporcionRecorte) {
        // El ancho manda; el alto sale de la proporción, anclado al lado contrario
        const k = this.factorProporcion(this.proporcionRecorte);
        let w = der - izq;
        const espacio = a.modo.includes('n') ? aba : 1 - arr;
        if (w * k > espacio) w = espacio / k;
        const h = w * k;
        if (a.modo.includes('w')) izq = der - w; else der = izq + w;
        if (a.modo.includes('n')) arr = aba - h; else aba = arr + h;
      }
      this.visorRecorte = { x: izq, y: arr, w: der - izq, h: aba - arr };
    }
    this.cdr.markForCheck();
  }

  soltarRecorte(): void {
    this.arrastreRecorte = null;
  }

  alternarPanelMejora(): void {
    this.panelMejoraAbierto = !this.panelMejoraAbierto;
    this.cdr.markForCheck();
  }

  /** Ajuste automático suave: algo más de luz, contraste y color. */
  mejorarAutomatico(): void {
    this.visorBrillo = 108;
    this.visorContraste = 112;
    this.visorSaturacion = 115;
    this.cdr.markForCheck();
  }

  quitarMejora(): void {
    this.visorBrillo = 100;
    this.visorContraste = 100;
    this.visorSaturacion = 100;
    this.cdr.markForCheck();
  }

  // ─── Guardar la foto mejorada ─────────────────────────────────────────────
  guardandoMejora = false;
  avisoVisor = '';
  avisoVisorError = false;
  confirmandoReemplazo = false;
  comparandoOriginal = false;
  private temporizadorAviso: any = null;

  /** Hay algo que guardar: ajustes de color, giro o volteo. */
  get hayCambiosGuardables(): boolean {
    return this.hayAjustesDeMejora || (this.visorRotacion % 360 !== 0) || this.visorEspejo || this.hayRecorte;
  }

  /** La foto ya fue reemplazada antes y el servidor conserva el original. */
  get tieneOriginalGuardado(): boolean {
    try {
      const m = JSON.parse(this.archivoSeleccionado?.metadatos || '{}');
      return !!m && !!m._respaldo_original;
    } catch {
      return false;
    }
  }

  get filtroImagenVisible(): string {
    return this.comparandoOriginal ? 'none' : this.filtroImagen;
  }

  comparar(activo: boolean): void {
    this.comparandoOriginal = activo;
    this.cdr.markForCheck();
  }

  private mostrarAvisoVisor(texto: string, error = false): void {
    this.avisoVisor = texto;
    this.avisoVisorError = error;
    clearTimeout(this.temporizadorAviso);
    this.temporizadorAviso = setTimeout(() => {
      this.avisoVisor = '';
      this.cdr.markForCheck();
    }, 4500);
    this.cdr.markForCheck();
  }

  /** Dibuja la foto con los ajustes (luz, contraste, color, giro, volteo) y la devuelve como JPEG. */
  private async generarImagenMejorada(archivo: Archivo): Promise<Blob> {
    const resp = await fetch(this.getFileUrl(archivo));
    if (!resp.ok) throw new Error('No se pudo leer la foto original');
    const bitmap = await createImageBitmap(await resp.blob());

    const giroVertical = Math.abs(this.visorRotacion / 90) % 2 === 1;
    const w = giroVertical ? bitmap.height : bitmap.width;
    const h = giroVertical ? bitmap.width : bitmap.height;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('El navegador no permite editar la imagen');

    const soportaFiltro = typeof (ctx as any).filter === 'string';
    if (soportaFiltro) (ctx as any).filter = this.filtroImagen;

    ctx.translate(w / 2, h / 2);
    ctx.rotate((this.visorRotacion * Math.PI) / 180);
    if (this.visorEspejo) ctx.scale(-1, 1);
    ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    bitmap.close?.();

    if (!soportaFiltro && this.hayAjustesDeMejora) {
      // Navegadores sin ctx.filter: se aplica el ajuste píxel a píxel
      const img = ctx.getImageData(0, 0, w, h);
      const d = img.data;
      const b = this.visorBrillo / 100, c = this.visorContraste / 100, s = this.visorSaturacion / 100;
      for (let i = 0; i < d.length; i += 4) {
        let r = d[i] * b, g = d[i + 1] * b, bl = d[i + 2] * b;
        r = (r - 128) * c + 128; g = (g - 128) * c + 128; bl = (bl - 128) * c + 128;
        const gris = 0.299 * r + 0.587 * g + 0.114 * bl;
        d[i] = Math.max(0, Math.min(255, gris + (r - gris) * s));
        d[i + 1] = Math.max(0, Math.min(255, gris + (g - gris) * s));
        d[i + 2] = Math.max(0, Math.min(255, gris + (bl - gris) * s));
      }
      ctx.putImageData(img, 0, 0);
    }

    let salida = canvas;
    if (this.hayRecorte) {
      const r = this.visorRecorte;
      const sx = Math.round(r.x * w), sy = Math.round(r.y * h);
      const sw = Math.max(1, Math.round(r.w * w)), sh = Math.max(1, Math.round(r.h * h));
      salida = document.createElement('canvas');
      salida.width = sw;
      salida.height = sh;
      salida.getContext('2d')!.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
    }

    return await new Promise<Blob>((ok, fallo) =>
      salida.toBlob(bl => (bl ? ok(bl) : fallo(new Error('No se pudo crear la imagen'))), 'image/jpeg', 0.92)
    );
  }

  private nombreBase(archivo: Archivo): string {
    return (archivo.nombreArchivo || 'foto').replace(/\.[^.]+$/, '');
  }

  /** Guarda la foto mejorada como una foto nueva de la actividad; la original no se toca. */
  async guardarMejoradaComoCopia(): Promise<void> {
    const original = this.archivoSeleccionado;
    if (!original || this.guardandoMejora) return;
    this.guardandoMejora = true;
    this.cdr.markForCheck();
    try {
      const blob = await this.generarImagenMejorada(original);
      const nombre = `${this.nombreBase(original)}_mejorada.jpg`;
      const fd = new FormData();
      fd.append('archivos', new File([blob], nombre, { type: 'image/jpeg' }));
      fd.append('actividadId', String(original.actividadId ?? this.actividadId));
      fd.append('tipo', 'foto');
      if (original.descripcion) fd.append('descripcion', original.descripcion);
      if (original.horaCaptura) fd.append('horaCaptura', original.horaCaptura);
      if (original.geolocalizacion) fd.append('geolocalizacion', original.geolocalizacion);
      if (original.fechaCreacion) fd.append('fechaCreacion', original.fechaCreacion);

      const res: any = await firstValueFrom(this.archivoService.subirArchivos(fd));
      if (res?.duplicados > 0 && !res?.insertados) {
        this.mostrarAvisoVisor('Ya existe una copia mejorada con ese nombre. Bórrala primero si quieres crear otra.', true);
      } else {
        this.mostrarAvisoVisor('✓ Copia guardada en esta actividad. La original no ha cambiado.');
        this.cargarArchivos();
      }
    } catch (err: any) {
      console.error('Error guardando copia mejorada', err);
      this.mostrarAvisoVisor('No se pudo guardar la copia. Inténtalo de nuevo.', true);
    } finally {
      this.guardandoMejora = false;
      this.cdr.markForCheck();
    }
  }

  pedirConfirmacionReemplazo(): void {
    this.confirmandoReemplazo = true;
    this.cdr.markForCheck();
  }

  cancelarReemplazo(): void {
    this.confirmandoReemplazo = false;
    this.cdr.markForCheck();
  }

  /** Cambia la foto de la ruta por la mejorada. El servidor guarda la original para poder volver. */
  async reemplazarOriginal(): Promise<void> {
    const original = this.archivoSeleccionado;
    if (!original || this.guardandoMejora) return;
    this.confirmandoReemplazo = false;
    this.guardandoMejora = true;
    this.cdr.markForCheck();
    try {
      const blob = await this.generarImagenMejorada(original);
      const fd = new FormData();
      fd.append('archivo', new File([blob], original.nombreArchivo || 'foto.jpg', { type: 'image/jpeg' }));
      const res = await firstValueFrom(this.archivoService.reemplazarImagen(original.id, fd));
      this.aplicarCambioDeRuta(original, res.rutaArchivo, res.metadatos);
      this.mostrarAvisoVisor('✓ Foto reemplazada. Puedes volver a la original cuando quieras.');
    } catch (err: any) {
      console.error('Error reemplazando foto', err);
      this.mostrarAvisoVisor('No se pudo reemplazar la foto. La original sigue igual.', true);
    } finally {
      this.guardandoMejora = false;
      this.cdr.markForCheck();
    }
  }

  async volverAlOriginal(): Promise<void> {
    const actual = this.archivoSeleccionado;
    if (!actual || this.guardandoMejora) return;
    this.guardandoMejora = true;
    this.cdr.markForCheck();
    try {
      const res = await firstValueFrom(this.archivoService.restaurarOriginal(actual.id));
      this.aplicarCambioDeRuta(actual, res.rutaArchivo, res.metadatos);
      this.mostrarAvisoVisor('✓ Has vuelto a la foto original.');
    } catch (err: any) {
      console.error('Error restaurando original', err);
      const msg = err?.status === 410 ? 'El archivo original ya no está en el servidor.' : 'No se pudo volver a la original.';
      this.mostrarAvisoVisor(msg, true);
    } finally {
      this.guardandoMejora = false;
      this.cdr.markForCheck();
    }
  }

  /** Actualiza en pantalla la ruta de la foto (sin recargar) y obliga al navegador a pedirla de nuevo. */
  private aplicarCambioDeRuta(archivo: Archivo, rutaArchivo: string, metadatos: string): void {
    archivo.rutaArchivo = rutaArchivo;
    archivo.metadatos = metadatos;
    delete this.urlsArchivos[archivo.id];
    const url = this.getFileUrl(archivo);
    this.urlsArchivos[archivo.id] = url + (url.includes('?') ? '&' : '?') + 'v=' + Date.now();
    this.resetVisor(true);
    this.archivos = [...this.archivos];
    this.cdr.detectChanges();
  }

  onRuedaVisor(ev: WheelEvent): void {
    if (!this.esFotoVisor) return;
    ev.preventDefault();
    this.fijarZoom(this.visorZoom * (ev.deltaY < 0 ? 1.15 : 1 / 1.15));
    this.cdr.markForCheck();
  }

  onDobleClicVisor(ev: MouseEvent): void {
    ev.stopPropagation();
    this.fijarZoom(this.visorZoom > 1 ? 1 : 2.5);
    this.cdr.markForCheck();
  }

  onPunteroAbajo(ev: PointerEvent): void {
    if (!this.esFotoVisor) return;
    (ev.currentTarget as HTMLElement).setPointerCapture?.(ev.pointerId);
    this.punteros.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.punteros.size === 2) {
      const [a, b] = Array.from(this.punteros.values());
      this.distanciaPinch = Math.hypot(a.x - b.x, a.y - b.y);
    }
    this.visorArrastrando = this.visorZoom > 1;
  }

  onPunteroMueve(ev: PointerEvent): void {
    const previo = this.punteros.get(ev.pointerId);
    if (!previo) return;
    const actual = { x: ev.clientX, y: ev.clientY };
    this.punteros.set(ev.pointerId, actual);

    if (this.punteros.size === 2) {
      // Pellizco: zoom con dos dedos
      const [a, b] = Array.from(this.punteros.values());
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.distanciaPinch > 0) this.fijarZoom(this.visorZoom * (d / this.distanciaPinch));
      this.distanciaPinch = d;
      this.cdr.markForCheck();
      return;
    }
    if (this.punteros.size === 1 && this.visorZoom > 1) {
      // Arrastrar para recorrer la foto ampliada
      this.visorPanX += actual.x - previo.x;
      this.visorPanY += actual.y - previo.y;
      this.cdr.markForCheck();
    }
  }

  onPunteroArriba(ev: PointerEvent): void {
    this.punteros.delete(ev.pointerId);
    if (this.punteros.size < 2) this.distanciaPinch = 0;
    if (this.punteros.size === 0) this.visorArrastrando = false;
    this.cdr.markForCheck();
  }

  /** Archivos por los que se puede pasar con las flechas del visor (respeta el filtro activo). */
  get archivosVisor(): Archivo[] {
    return (this.archivosMostrados || []).filter(a =>
      ['foto', 'imagen', 'video', 'audio'].includes(String(a.tipo))
    );
  }

  get indiceVisor(): number {
    if (!this.archivoSeleccionado) return -1;
    return this.archivosVisor.findIndex(a => a.id === this.archivoSeleccionado!.id);
  }

  get hayAnteriorVisor(): boolean {
    return this.indiceVisor > 0;
  }

  get haySiguienteVisor(): boolean {
    const i = this.indiceVisor;
    return i >= 0 && i < this.archivosVisor.length - 1;
  }

  /** Pasa al archivo anterior (-1) o siguiente (+1) dentro del visor. */
  navegarVisor(direccion: -1 | 1): void {
    const lista = this.archivosVisor;
    const destino = this.indiceVisor + direccion;
    if (destino < 0 || destino >= lista.length) return;
    this.archivoSeleccionado = lista[destino];
    this.resetVisor(false); // cada foto empieza sin zoom ni giro (los ajustes de color se mantienen)
    this.cdr.detectChanges();
  }

  /** Abre la foto en el visualizador avanzado (zoom) en otra pestaña. */
  abrirVisualizadorAvanzado(archivo: Archivo): void {
    const url = this.getFileUrl(archivo);
    const fullUrl = `${window.location.origin}/visualizador-foto?url=${encodeURIComponent(url)}&descripcion=${encodeURIComponent(archivo.descripcion || '')}`;
    window.open(fullUrl, '_blank', 'noopener,noreferrer');
  }

  private toqueInicioX: number | null = null;

  onToqueVisorInicio(ev: TouchEvent): void {
    if (ev.touches.length > 1) this.huboMultitoque = true;
    else this.huboMultitoque = false;
    this.toqueInicioX = ev.changedTouches[0]?.clientX ?? null;
  }

  onToqueVisorFin(ev: TouchEvent): void {
    if (this.toqueInicioX === null) return;
    const dx = (ev.changedTouches[0]?.clientX ?? this.toqueInicioX) - this.toqueInicioX;
    this.toqueInicioX = null;
    // Con zoom o con dos dedos el gesto es de zoom/arrastre, no de cambio de foto
    if (this.huboMultitoque || this.visorZoom > 1.05) return;
    if (Math.abs(dx) < 60) return;
    this.navegarVisor(dx < 0 ? 1 : -1); // deslizar a la izquierda = siguiente
  }

  @HostListener('document:keydown', ['$event'])
  onTeclaVisor(ev: KeyboardEvent): void {
    if (!this.archivoSeleccionado) return;
    if (this.modoRecorte) {
      if (ev.key === 'Escape' || ev.key === 'Enter') this.aceptarRecorte();
      return;
    }
    if (ev.key === 'Escape') this.cerrarModal();
    else if (ev.key === 'ArrowRight') this.navegarVisor(1);
    else if (ev.key === 'ArrowLeft') this.navegarVisor(-1);
    else if (this.esFotoVisor && (ev.key === '+' || ev.key === '=')) this.zoomVisor(1.25);
    else if (this.esFotoVisor && (ev.key === '-' || ev.key === '_')) this.zoomVisor(1 / 1.25);
    else if (this.esFotoVisor && (ev.key === 'r' || ev.key === 'R')) this.rotarVisor(ev.shiftKey ? -90 : 90);
    else if (this.esFotoVisor && ev.key === '0') { this.resetVisor(false); this.cdr.markForCheck(); }
  }

  /** Herramientas avanzadas (IA, GPS, fechas...) plegadas por defecto. */
  mostrarHerramientas = false;

  toggleHerramientas(): void {
    this.mostrarHerramientas = !this.mostrarHerramientas;
    this.cdr.markForCheck();
  }

  editarArchivo(archivo: Archivo): void {
    this.router.navigate([
      '/viajes-previstos',
      this.viajePrevistoId,
      'itinerarios',
      this.itinerarioId,
      'actividades',
      this.actividadId,
      'archivos',
      'editar',
      archivo.id
    ]);
  }

  getFileUrl(archivo: Archivo): string {
    if (this.urlsArchivos[archivo.id]) {
      return this.urlsArchivos[archivo.id];
    }

    let url: string;
    if (environment.apiUrl.includes('ngrok')) {
      url = `${environment.apiUrl}/archivos/${archivo.id}/mostrar?ngrok-skip-browser-warning=1&_t=${archivo.id}`;
    } else {
      url = this.getDirectFileUrl(archivo);
    }

    this.urlsArchivos[archivo.id] = url;
    return url;
  }

  private getDirectFileUrl(archivo: Archivo): string {
    if (!archivo.rutaArchivo) return '';

    // Extraer el nombre de archivo o ruta relativa sin 'uploads/' si ya existe al inicio
    let rutaLimpia = archivo.rutaArchivo;
    if (rutaLimpia.startsWith('uploads/')) {
      rutaLimpia = rutaLimpia.substring(8); // Eliminar 'uploads/'
    } else if (rutaLimpia.startsWith('uploads\\')) {
      rutaLimpia = rutaLimpia.substring(8); // Eliminar 'uploads\'
    }

    // Si la ruta es absoluta antigua (legacy): extraer solo el nombre del archivo
    if (rutaLimpia.includes('C:\\') || rutaLimpia.startsWith('/')) {
      rutaLimpia = rutaLimpia.split(/[\\/]/).pop() || '';
    }

    if (environment.production) {
      return `/uploads/${rutaLimpia}`;
    } else {
      return `${environment.apiUrl}/uploads/${rutaLimpia}`;
    }
  }


  getFileExtension(filename: string): string {
    return filename.split('.').pop()?.toLowerCase() || '';
  }

  formatDate(dateString?: string): string {
    if (!dateString) return 'Fecha no disponible';
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return 'Fecha inválida';
    return date.toLocaleString();
  }

  descargarArchivo(id: number): void {
    this.archivoService.descargarArchivo(id).subscribe(blob => {
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      const archivo = this.archivos.find(a => a.id === id);
      a.href = url;
      a.download = archivo?.nombreArchivo || 'archivo';
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    });
  }

  eliminarArchivo(id: number): void {
    if (confirm('¿Estás seguro de que quieres eliminar este archivo?')) {
      this.archivoService.eliminarArchivo(id).subscribe({
        next: () => {
          this.archivos = this.archivos.filter(a => a.id !== id);

          if (this.urlsArchivos[id]) {
            if (this.urlsArchivos[id].startsWith('blob:')) {
              URL.revokeObjectURL(this.urlsArchivos[id]);
            }
            delete this.urlsArchivos[id];
            delete this.estadoCarga[id];
          }

          if (this.archivoSeleccionado && this.archivoSeleccionado.id === id) {
            this.cerrarModal();
          }

          this.cdr.detectChanges();
        },
        error: err => {
          console.error('Error al eliminar archivo:', err);
          alert('No se pudo eliminar el archivo. Inténtalo de nuevo.');
        }
      });
    }
  }

  onImgError(ev: Event): void {
    const img = ev.target as HTMLImageElement;
    if (img) {
      img.src = '/assets/images/image-not-found.png';
    }
  }

  volverAItinerario(): void {
    this.router.navigate([
      '/viajes-previstos',
      this.viajePrevistoId,
      'itinerarios',
      this.itinerarioId,
      'actividades'
    ], { queryParams: { scrollId: this.actividadId } });
  }

  private scrollToTargetElement(): void {
    if (!this.targetScrollId) return;
    const scrollId = this.targetScrollId;
    this.targetScrollId = null; // resetear para evitar scroll secundario no deseado

    setTimeout(() => {
      const el = document.getElementById(`archivo-${scrollId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('highlight-card');
        setTimeout(() => el.classList.remove('highlight-card'), 2500);
      }
    }, 300);
  }

  verEnFormatoLibro(): void {
    this.router.navigate([
      '/viajes-previstos',
      this.viajePrevistoId,
      'itinerarios',
      this.itinerarioId,
      'actividades',
      this.actividadId,
      'libro'
    ]);
  }

  getEstadoCarga(archivoId: number): string {
    return this.estadoCarga[archivoId] || 'listo';
  }

  trackByArchivoId(index: number, archivo: Archivo): number {
    return archivo.id;
  }

  setVista(esGaleria: boolean): void {
    this.modoGaleria = esGaleria;
    try { localStorage.setItem('archivos_vista', esGaleria ? 'galeria' : 'lista'); } catch { /* sin almacenamiento */ }
    this.cdr.detectChanges();
  }

  toggleVista(): void {
    this.setVista(!this.modoGaleria);
  }

  cargarDetallesCabecera(): void {
    if (this.actividadId) {
      this.actividadService.getActividadPorId(this.actividadId).subscribe({
        next: (act) => {
          this.actividad = act;
          this.cdr.detectChanges();
        },
        error: (err) => console.warn('No se pudo cargar la actividad para la cabecera:', err)
      });
    }

    if (this.itinerarioId) {
      this.itinerarioService.getById(this.itinerarioId).subscribe({
        next: (itin) => {
          this.itinerario = itin;
          this.cdr.detectChanges();
        },
        error: (err) => console.warn('No se pudo cargar el itinerario para la cabecera:', err)
      });
    }
  }


  ngOnDestroy(): void {
    this.observadorImg?.disconnect();
    if (this.eventSourceIA) {
      this.eventSourceIA.close();
      this.eventSourceIA = null;
    }

    Object.values(this.urlsArchivos).forEach(url => {
      if (url.startsWith('blob:')) {
        URL.revokeObjectURL(url);
      }
    });

    document.body.style.overflow = 'auto';
  }

  // ============================================
  // MÉTODOS PARA ARCHIVOS ASOCIADOS (NUEVOS)
  // ============================================

  private cargarArchivosAsociados(): void {
    let pendientes = this.archivos.length;
    this.archivos.forEach(archivo => {
      this.archivoService.getArchivosAsociados(archivo.id).subscribe({
        next: asociados => {
          archivo.archivosAsociados = asociados;
          console.log(`Archivo principal ID ${archivo.id} - Archivos asociados recibidos:`, asociados);
        },
        error: err => {
          console.error(`Error cargando archivos asociados para archivo ${archivo.id}:`, err);
          archivo.archivosAsociados = [];
        },
        complete: () => {
          pendientes--;
          if (pendientes === 0) {
            // Cuando todas las peticiones han acabado, forzamos una sola actualización global
            this.cdr.detectChanges();
            console.log('Todos los archivos asociados cargados y vista actualizada');
          }
        }
      });
    });
  }



  tieneArchivoAsociado(archivo: Archivo, tipo: 'audio' | 'texto' | 'mapa_ubicacion' | 'gpx' | 'manifest' | 'estadisticas'): boolean {
    const tiene = !!archivo.archivosAsociados?.some(a => a.tipo === tipo);
    console.log(`Archivo ${archivo.id} tiene archivo asociado tipo '${tipo}': ${tiene}`);
    return tiene;
  }


  // ✅ DESPUÉS - CORRECTO
  abrirArchivoAsociado(
    archivo: Archivo,
    tipo: 'audio' | 'texto' | 'mapa_ubicacion' | 'gpx' | 'manifest' | 'estadisticas'
  ): void {

    const asociado = archivo.archivosAsociados?.find(a => a.tipo === tipo);
    if (!asociado) return;

    switch (tipo) {
      case 'audio':
        this.reproducirAudio(asociado);
        break;
      case 'texto':
        this.mostrarTexto(asociado);
        break;
      case 'mapa_ubicacion':
        this.mostrarImagen(asociado);
        break;
      case 'gpx':
        this.mostrarMapaGPXIndividual(asociado);  // ← Abre mapa con satélite
        break;
      case 'manifest':
        this.mostrarJSON(asociado);
        break;
      case 'estadisticas':
        this.mostrarJSON(asociado);
        break;
    }
  }


  private reproducirAudio(asociado: ArchivoAsociado): void {
    console.log('Reproducir audio asociado:', asociado);

    if (!asociado || !asociado.id || !asociado.rutaArchivo) {
      console.error('El objeto asociado no es válido o le faltan propiedades (id o rutaArchivo).');
      alert('Audio asociado inválido o incompleto.');
      return;
    }

    const url = this.archivoService.getUrlArchivoAsociado(asociado);
    console.log('URL archivo asociado:', url);

    if (!url) {
      alert('No se pudo obtener la URL del audio asociado.');
      return;
    }

    // Crear contenedor para audio y botón cerrar
    const container = document.createElement('div');
    container.style.position = 'fixed';
    container.style.bottom = '20px';
    container.style.left = '50%';
    container.style.transform = 'translateX(-50%)';
    container.style.backgroundColor = 'rgba(0,0,0,0.8)';
    container.style.padding = '10px 20px';
    container.style.borderRadius = '5px';
    container.style.zIndex = '10000';
    container.style.display = 'flex';
    container.style.alignItems = 'center';
    container.style.gap = '10px';

    // Crear elemento audio
    const audioElement = document.createElement('audio');
    audioElement.controls = true;
    audioElement.src = url;
    audioElement.volume = 1.0;

    // Crear botón cerrar
    const btnCerrar = document.createElement('button');
    btnCerrar.textContent = 'Cerrar';
    btnCerrar.style.cursor = 'pointer';
    btnCerrar.style.background = '#f44336';
    btnCerrar.style.color = 'white';
    btnCerrar.style.border = 'none';
    btnCerrar.style.borderRadius = '3px';
    btnCerrar.style.padding = '5px 10px';
    btnCerrar.onclick = () => {
      audioElement.pause();
      container.remove();
    };

    // Construir UI
    container.appendChild(audioElement);
    container.appendChild(btnCerrar);
    document.body.appendChild(container);

    // Intentar reproducir
    audioElement.play().catch(err => {
      console.error('Error reproduciendo audio:', err);
      alert('No se pudo reproducir el audio, usa el botón para cerrar y prueba manualmente');
    });
  }


  /**
   * REPRODUCIR AUDIO PRINCIPAL (Standalone)
   */
  public reproducirAudioPrincipal(archivo: Archivo): void {
    console.log('Reproducir audio principal:', archivo);

    const url = this.getFileUrl(archivo);
    console.log('URL archivo principal:', url);

    if (!url) {
      alert('No se pudo obtener la URL del audio.');
      return;
    }

    // Crear contenedor para audio y botón cerrar
    const container = document.createElement('div');
    container.style.position = 'fixed';
    container.style.bottom = '20px';
    container.style.left = '50%';
    container.style.transform = 'translateX(-50%)';
    container.style.backgroundColor = 'rgba(0,0,0,0.8)';
    container.style.padding = '10px 20px';
    container.style.borderRadius = '5px';
    container.style.zIndex = '10000';
    container.style.display = 'flex';
    container.style.alignItems = 'center';
    container.style.gap = '10px';

    // Crear elemento audio
    const audioElement = document.createElement('audio');
    audioElement.controls = true;
    audioElement.src = url;
    audioElement.volume = 1.0;

    // Crear botón cerrar
    const btnCerrar = document.createElement('button');
    btnCerrar.textContent = 'Cerrar';
    btnCerrar.style.cursor = 'pointer';
    btnCerrar.style.background = '#f44336';
    btnCerrar.style.color = 'white';
    btnCerrar.style.border = 'none';
    btnCerrar.style.borderRadius = '3px';
    btnCerrar.style.padding = '5px 10px';
    btnCerrar.onclick = () => {
      audioElement.pause();
      container.remove();
    };

    // Construir UI
    container.appendChild(audioElement);
    container.appendChild(btnCerrar);
    document.body.appendChild(container);

    // Intentar reproducir
    audioElement.play().catch(err => {
      console.error('Error reproduciendo audio principal:', err);
      alert('No se pudo reproducir el audio, usa el botón para cerrar y prueba manualmente');
    });
  }


  // ============================================
  // MÉTODOS PARA TRANSCRIPCIÓN (STT)
  // ============================================

  /**
   * Inicia el proceso de transcripción para un archivo
   */
  onTranscribe(archivo: Archivo): void {
    if (this.estaTranscribiendo) return;

    this.archivoATranscribir = archivo;
    
    // Si ya tiene transcripción, la mostramos en el modal directamente
    if (archivo.transcripcion_raw) {
      this.transcripcionResult = archivo.transcripcion_raw;
      this.mostrarModalTranscripcion = true;
      this.cdr.markForCheck();
      return;
    }

    this.ejecutarTranscripcion(archivo.id);
  }

  /**
   * Llama al servicio para obtener la transcripción de la IA
   */
  ejecutarTranscripcion(archivoId: number, force: boolean = false): void {
    this.estaTranscribiendo = true;
    this.cdr.markForCheck();

    this.archivoService.transcribirAudio(archivoId, force).subscribe({
      next: (res) => {
        this.transcripcionResult = res.text;
        
        // Actualizar el objeto local con la transcripción raw para futuras consultas
        if (this.archivoATranscribir && this.archivoATranscribir.id === archivoId) {
          this.archivoATranscribir.transcripcion_raw = res.text;
        }

        this.mostrarModalTranscripcion = true;
        this.estaTranscribiendo = false;
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error('Error en transcripción:', err);
        const errorMsg = err.error?.error || err.message || 'Error desconocido';
        alert('Error al transcribir: ' + errorMsg);
        this.estaTranscribiendo = false;
        this.cdr.markForCheck();
      }
    });
  }

  /**
   * Guarda el texto revisado en la descripción del archivo
   */
  onSaveTranscripcion(nuevoTexto: string): void {
    if (!this.archivoATranscribir) return;

    const id = this.archivoATranscribir.id;
    this.archivoService.actualizarArchivo(id, { descripcion: nuevoTexto }).subscribe({
      next: () => {
        // Actualizar localmente en la lista de archivos
        const arch = this.archivos.find(a => a.id === id);
        if (arch) {
          arch.descripcion = nuevoTexto;
        }
        
        this.cerrarModalTranscripcion();
        alert('Descripción actualizada correctamente');
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error('Error al guardar descripción:', err);
        alert('Error al guardar la descripción');
      }
    });
  }

  /**
   * Cierra el modal y limpia el estado
   */
  cerrarModalTranscripcion(): void {
    this.mostrarModalTranscripcion = false;
    this.transcripcionResult = '';
    this.archivoATranscribir = null;
    this.cdr.markForCheck();
  }


  private mostrarTexto(asociado: ArchivoAsociado): void {
    // ✅ Validar que el ID existe antes de usarlo
    if (!asociado.id) {
      console.error('El archivo asociado no tiene ID');
      alert('No se pudo cargar el texto: archivo sin ID');
      return;
    }

    this.archivoService.descargarArchivoAsociado(asociado.id).subscribe({
      next: blob => {
        blob.text().then(contenido => {
          alert(`Contenido del texto:\n\n${contenido}`);
        });
      },
      error: err => {
        console.error('Error mostrando texto:', err);
        alert('No se pudo cargar el texto');
      }
    });
  }

  private mostrarImagen(asociado: ArchivoAsociado): void {
    console.log('Mostrar imagen asociada:', asociado);

    if (!asociado || !asociado.id || !asociado.rutaArchivo) {
      console.error('El objeto asociado no es válido o le faltan propiedades (id o rutaArchivo).');
      alert('Imagen asociada inválida o incompleta.');
      return;
    }

    const url = this.archivoService.getUrlArchivoAsociado(asociado);
    console.log('URL imagen asociada:', url);

    if (!url) {
      alert('No se pudo obtener la URL de la imagen asociada.');
      return;
    }

    // ========================================
    // SOLUCIÓN SIMPLIFICADA - MODAL BÁSICO
    // ========================================

    // Crear overlay de fondo
    const overlay = document.createElement('div');
    overlay.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      background-color: rgba(0, 0, 0, 0.95);
      z-index: 10000;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    `;

    // Wrapper para la imagen (con overflow)
    const wrapper = document.createElement('div');
    wrapper.style.cssText = `
      width: 100%;
      height: 85%;
      overflow: scroll;
      -webkit-overflow-scrolling: touch;
      display: flex;
      align-items: center;
      justify-content: center;
      position: relative;
    `;

    // Imagen
    const img = document.createElement('img');
    img.src = url;
    img.style.cssText = `
      display: block;
      width: 100%;
      height: auto;
      user-select: none;
      -webkit-user-select: none;
      pointer-events: auto;
    `;
    img.draggable = false;

    // Botón cerrar
    const btnCerrar = document.createElement('button');
    btnCerrar.textContent = 'Cerrar';
    btnCerrar.style.cssText = `
      margin-top: 15px;
      padding: 12px 30px;
      background: #f44336;
      color: white;
      border: none;
      border-radius: 5px;
      font-size: 18px;
      font-weight: bold;
      cursor: pointer;
      z-index: 10002;
    `;

    const cerrar = () => {
      document.body.removeChild(overlay);
      document.body.style.overflow = 'auto';
    };

    btnCerrar.onclick = cerrar;

    // ========================================
    // ZOOM CON PINCH - DETECCIÓN BÁSICA
    // ========================================

    let escala = 1;
    let tocando = false;

    wrapper.addEventListener('touchstart', (e: TouchEvent) => {
      console.log('👆 touchstart - dedos:', e.touches.length);
      if (e.touches.length === 2) {
        tocando = true;
        e.preventDefault();
        console.log('✌️ DOS DEDOS DETECTADOS');
      }
    }, { passive: false });

    wrapper.addEventListener('touchmove', (e: TouchEvent) => {
      if (e.touches.length === 2 && tocando) {
        e.preventDefault();

        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const distancia = Math.sqrt(dx * dx + dy * dy);

        // Cambiar tamaño de la imagen directamente
        escala = Math.min(Math.max(distancia / 100, 1), 5);
        img.style.width = `${escala * 100}%`;

        console.log('🔎 ZOOM - Escala:', escala.toFixed(2), 'Distancia:', distancia.toFixed(0));
      }
    }, { passive: false });

    wrapper.addEventListener('touchend', (e: TouchEvent) => {
      console.log('🖐️ touchend - dedos restantes:', e.touches.length);
      if (e.touches.length < 2) {
        tocando = false;
        console.log('✅ FIN ZOOM - Escala final:', escala.toFixed(2));
      }
    });

    // Construir UI
    wrapper.appendChild(img);
    overlay.appendChild(wrapper);
    overlay.appendChild(btnCerrar);
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';

    // Error
    img.onerror = () => {
      alert('No se pudo cargar la imagen');
      cerrar();
    };

    console.log('✨ Modal imagen creado - ESPERANDO TOQUES');
  }

  /**
   * Descargar archivo asociado
   */
  private descargarArchivoAsociado(asociado: ArchivoAsociado, nombreDefault: string): void {
    if (!asociado.id) {
      console.error('El archivo asociado no tiene ID');
      alert('No se pudo descargar el archivo');
      return;
    }

    this.archivoService.descargarArchivoAsociado(asociado.id).subscribe({
      next: blob => {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = asociado.nombreArchivo || nombreDefault;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);
      },
      error: err => {
        console.error('Error descargando archivo:', err);
        alert('No se pudo descargar el archivo');
      }
    });
  }
  /**
   * Mostrar contenido JSON (manifest o estadísticas)
   */
  private mostrarJSON(asociado: ArchivoAsociado): void {
    if (!asociado.id) {
      console.error('El archivo asociado no tiene ID');
      alert('No se pudo cargar el archivo JSON');
      return;
    }

    this.archivoService.descargarArchivoAsociado(asociado.id).subscribe({
      next: blob => {
        blob.text().then(contenido => {
          try {
            const json = JSON.parse(contenido);
            const formateado = JSON.stringify(json, null, 2);

            // Crear modal para mostrar JSON formateado
            const overlay = document.createElement('div');
            overlay.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background-color: rgba(0, 0, 0, 0.95);
            z-index: 10000;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            padding: 20px;
          `;

            const pre = document.createElement('pre');
            pre.textContent = formateado;
            pre.style.cssText = `
            background: #1e1e1e;
            color: #d4d4d4;
            padding: 20px;
            border-radius: 8px;
            overflow: auto;
            max-width: 90%;
            max-height: 80%;
            font-family: 'Courier New', monospace;
            font-size: 12px;
          `;

            const btnCerrar = document.createElement('button');
            btnCerrar.textContent = 'Cerrar';
            btnCerrar.style.cssText = `
            margin-top: 15px;
            padding: 12px 30px;
            background: #f44336;
            color: white;
            border: none;
            border-radius: 5px;
            font-size: 16px;
            cursor: pointer;
          `;

            const cerrar = () => {
              document.body.removeChild(overlay);
              document.body.style.overflow = 'auto';
            };

            btnCerrar.onclick = cerrar;

            overlay.appendChild(pre);
            overlay.appendChild(btnCerrar);
            document.body.appendChild(overlay);
            document.body.style.overflow = 'hidden';

          } catch (e) {
            alert(`Error parseando JSON:\n\n${contenido.substring(0, 500)}`);
          }
        });
      },
      error: err => {
        console.error('Error mostrando JSON:', err);
        alert('No se pudo cargar el archivo JSON');
      }
    });
  }

  // ✨ MOSTRAR MAPA GPX INDIVIDUAL
  private mostrarMapaGPXIndividual(asociado: ArchivoAsociado): void {
    if (!asociado || !asociado.id || !asociado.rutaArchivo) {
      alert('Archivo GPX inválido');
      return;
    }

    console.log('📍 Obteniendo GPX individual:', asociado.nombreArchivo);

    this.archivoService.descargarArchivoAsociado(asociado.id).subscribe({
      next: (blob) => {
        const reader = new FileReader();
        reader.onload = (e: any) => {
          const gpxText = e.target.result;
          this.parseGPXIndividual(gpxText);
          this.mostrarModalGPXIndividual = true;

          this.cdr.detectChanges();

          this.ngZone.onStable.pipe(take(1)).subscribe(() => {
            this.inicializarMapaGPXIndividual();
          });
        };
        reader.readAsText(blob);
      },
      error: err => {
        console.error('❌ Error obteniendo GPX:', err);
        alert('Error al cargar el GPX');
      }
    });
  }

  // ✨ PARSEAR GPX INDIVIDUAL
  private parseGPXIndividual(gpxText: string): void {
    const parser = new DOMParser();
    const gpxDoc = parser.parseFromString(gpxText, 'text/xml');

    const trkpts = gpxDoc.getElementsByTagName('trkpt');
    this.coordenadasGPXIndividual = [];

    for (let i = 0; i < trkpts.length; i++) {
      const lat = parseFloat(trkpts[i].getAttribute('lat') || '0');
      const lon = parseFloat(trkpts[i].getAttribute('lon') || '0');

      if (lat !== 0 && lon !== 0) {
        this.coordenadasGPXIndividual.push([lat, lon]);
      }
    }

    console.log('✅ GPX parseado. Puntos:', this.coordenadasGPXIndividual.length);
  }

  // ✨ INICIALIZAR MAPA GPX INDIVIDUAL
  private inicializarMapaGPXIndividual(): void {
    if (this.coordenadasGPXIndividual.length === 0) {
      console.warn('⚠️ No hay coordenadas');
      return;
    }

    import('leaflet').then(L => {
      if (this.mapaGPXIndividual) {
        this.mapaGPXIndividual.remove();
      }

      const container = document.getElementById('mapa-gpx-individual');
      if (!container) {
        console.error('❌ Contenedor no encontrado');
        return;
      }

      container.innerHTML = '';

      try {
        this.mapaGPXIndividual = L.map(container, {
          attributionControl: true,
          zoomControl: true
        }).setView(
          [this.coordenadasGPXIndividual[0][0], this.coordenadasGPXIndividual[0][1]],
          13
        );

        // ✨ CAPA DE SATÉLITE (ESRI)
        L.tileLayer(
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
          {
            attribution: 'Tiles &copy; Esri',
            maxZoom: 18
          }
        ).addTo(this.mapaGPXIndividual);

        // Dibujar ruta con polyline roja
        L.polyline(this.coordenadasGPXIndividual, {
          color: '#FF0000',
          weight: 3,
          opacity: 0.8,
          dashArray: '5, 10'
        }).addTo(this.mapaGPXIndividual);

        // Marcador de INICIO (verde)
        L.circleMarker(this.coordenadasGPXIndividual[0], {
          radius: 8,
          fillColor: '#00FF00',
          color: '#000',
          weight: 2,
          opacity: 1,
          fillOpacity: 0.8
        }).bindPopup('🟢 Inicio').addTo(this.mapaGPXIndividual);

        // Marcador de FIN (rojo)
        L.circleMarker(this.coordenadasGPXIndividual[this.coordenadasGPXIndividual.length - 1], {
          radius: 8,
          fillColor: '#FF0000',
          color: '#000',
          weight: 2,
          opacity: 1,
          fillOpacity: 0.8
        }).bindPopup('🔴 Fin').addTo(this.mapaGPXIndividual);

        // Ajustar vista a la ruta completa
        const bounds = L.latLngBounds(this.coordenadasGPXIndividual);
        this.mapaGPXIndividual.fitBounds(bounds, { padding: [50, 50] });

        console.log('✅ Mapa GPX individual inicializado');
      } catch (error) {
        console.error('❌ Error inicializando Leaflet:', error);
      }
    });
  }

  // ✨ CERRAR MODAL GPX INDIVIDUAL
  cerrarModalGPXIndividual(): void {
    this.mostrarModalGPXIndividual = false;
    if (this.mapaGPXIndividual) {
      this.mapaGPXIndividual.remove();
      this.mapaGPXIndividual = null;
    }
  }


  /**
   * Cargar direcciones de forma progresiva con delay entre peticiones
   */
  private async cargarDireccionesProgresivamente(): Promise<void> {
    console.log(`🌍 Iniciando carga progresiva de ${this.archivos.length} direcciones...`);

    for (let i = 0; i < this.archivos.length; i++) {
      const archivo = this.archivos[i];

      if (archivo.geolocalizacion && archivo.geolocalizacion !== 'No disponible') {
        // Si ya está en caché, continuar
        if (this.direccionesCache[archivo.geolocalizacion]) {
          continue;
        }

        // Obtener dirección con rate limiting
        try {
          const direccion = await this.obtenerDireccion(archivo.geolocalizacion);

          // Forzar actualización de la vista
          this.cdr.detectChanges();

          console.log(`✅ Dirección ${i + 1}/${this.archivos.length} cargada:`, direccion);

        } catch (error) {
          console.warn(`⚠️ Error cargando dirección ${i + 1}:`, error);
        }
      }
    }

    console.log('🏁 Carga de direcciones completada');
  }

  // ============================================
  // MÉTODOS PARA BÚSQUEDA EN AUDIOPHOTOAPP
  // ============================================

  /**
   * Verifica si el archivo tiene archivos asociados (cualquier tipo)
   */
  tieneArchivosAsociados(archivo: Archivo): boolean {
    return !!(archivo.archivosAsociados && archivo.archivosAsociados.length > 0);
  }

  /**
   * Extrae el nombre base sin extensión
   */
  extraerNombreBase(nombreArchivo: string): string {
    return nombreArchivo.replace(/\.[^/.]+$/, '');
  }

  /**
   * Abre selector de carpeta para buscar en AudioPhotoApp
   */
  async buscarEnAudioPhotoApp(archivo: Archivo): Promise<void> {
    const nombreBase = this.extraerNombreBase(archivo.nombreArchivo);
    this.nombreBaseBusqueda = nombreBase;
    this.archivoActualBusqueda = archivo;

    try {
      const input = document.createElement('input');
      input.type = 'file';
      (input as any).webkitdirectory = true;
      input.multiple = true;

      const filesPromise = new Promise<FileList | null>((resolve) => {
        input.onchange = () => resolve(input.files);
        (input as any).oncancel = () => resolve(null);
      });

      input.click();
      const files = await filesPromise;

      if (!files || files.length === 0) return;

      this.archivosEncontradosAudio = [];

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const nombreSinExt = this.extraerNombreBase(file.name);

        if (nombreSinExt.startsWith(nombreBase) && file.name !== archivo.nombreArchivo) {
          const ext = file.name.split('.').pop()?.toLowerCase() || '';
          let tipo: 'audio' | 'gpx' | 'mapa_ubicacion' = 'mapa_ubicacion';

          if (ext === 'gpx') tipo = 'gpx';
          else if (['m4a', 'mp3', 'wav'].includes(ext)) tipo = 'audio';

          this.archivosEncontradosAudio.push({
            nombre: file.name,
            rutaRelativa: (file as any).webkitRelativePath || file.name,
            tipo,
            file,
            tamaño: file.size,
            seleccionado: true
          });
        }
      }

      if (this.archivosEncontradosAudio.length > 0) {
        this.mostrarModalBusquedaAudio = true;
      } else {
        alert(`No se encontraron archivos que empiecen con "${nombreBase}"`);
      }
      this.cdr.detectChanges();

    } catch (error: any) {
      alert(`Error: ${error.message}`);
    }
  }

  hayArchivosSeleccionados(): boolean {
    return this.archivosEncontradosAudio.some(a => a.seleccionado);
  }

  async importarArchivosSeleccionados(): Promise<void> {
    const seleccionados = this.archivosEncontradosAudio.filter(a => a.seleccionado);
    if (!seleccionados.length || !this.archivoActualBusqueda) return;

    let importados = 0;
    for (const archivo of seleccionados) {
      const formData = new FormData();
      formData.append('archivo', archivo.file);
      formData.append('archivoPrincipalId', this.archivoActualBusqueda.id.toString());
      formData.append('tipo', archivo.tipo);
      formData.append('nombreArchivo', archivo.nombre);

      try {
        const response = await fetch(`${environment.apiUrl}/archivos-asociados/subir`, {
          method: 'POST',
          body: formData
        });
        if (response.ok) importados++;
      } catch (err) {
        console.error(`Error importando ${archivo.nombre}:`, err);
      }
    }

    alert(`${importados} de ${seleccionados.length} archivos importados`);
    this.cerrarModalBusquedaAudio();
    this.cargarArchivosAsociados();
    this.cdr.detectChanges();
  }

  cerrarModalBusquedaAudio(): void {
    this.mostrarModalBusquedaAudio = false;
    this.archivosEncontradosAudio = [];
    this.archivoActualBusqueda = null;
    this.nombreBaseBusqueda = '';
    this.cdr.detectChanges();
  }

  getIconoTipo(tipo: string): string {
    switch (tipo) {
      case 'audio': return 'fa fa-volume-up';
      case 'gpx': return 'fa fa-map-marked-alt';
      case 'mapa_ubicacion': return 'fa fa-map';
      default: return 'fa fa-file';
    }
  }

  // ============================================
  // CORRECCIÓN DE FECHAS AUTOMÁTICA
  // ============================================

  corregirFechasDesdeNombre(): void {
    if (!this.archivos || this.archivos.length === 0) {
      alert('⚠️ No hay archivos para procesar');
      return;
    }

    const mensaje = `¿Deseas corregir las fechas automáticamente desde los nombres de archivo?

Esto actualizará:
✓ Fechas y horas de ${this.archivos.length} archivo(s)
✓ Fecha del itinerario
✓ Fecha del viaje

Los archivos sin fecha en el nombre usarán la fecha del archivo anterior.

Formatos soportados:
- IMG_20220129_134353.jpg
- IMG20250501143632.jpg
- 2014-11-15 12.25.30.jpg (Espacios y puntos)
- IMG-20141115-WA0014.jpeg (WhatsApp)
- 2014-11-15.jpg (Solo fecha)
- 1767698649281_archivo.jpg (Timestamp)`;

    if (!confirm(mensaje)) {
      return;
    }

    this.archivoService.corregirFechasNombre(this.actividadId).subscribe({
      next: (response) => {
        alert(`✅ Fechas corregidas exitosamente\n\n` +
          `📝 Archivos actualizados: ${response.archivosActualizados}\n` +
          `⚠️ Archivos sin fecha: ${response.archivosSinFecha || 0}\n\n` +
          `Se recargará la lista para ver los cambios.`);

        // Recargar archivos para ver los cambios
        this.cargarArchivos();
      },
      error: (error) => {
        const errorMsg = error.error?.error || 'No se pudieron corregir las fechas';
        alert(`❌ Error: ${errorMsg}\n\n` +
          `Asegúrate de que los nombres de archivo contengan fechas en estos formatos:\n` +
          `• IMG_20220129_134353.jpg\n` +
          `• JPEG_20251230_105305_1767088385958.jpg\n` +
          `• 1767698649281_archivo.jpg`);
      }
    });
  }

  // ============================================
  // 📍 ASIGNACIÓN AUTOMÁTICA DE LOCALIZACIÓN
  // ============================================

  private getTimestampArchivo(archivo: Archivo): number {
    if (!archivo.fechaCreacion) return 0;
    const fecha = new Date(archivo.fechaCreacion);
    if (isNaN(fecha.getTime())) return 0;
    if (archivo.horaCaptura) {
      const partes = archivo.horaCaptura.split(':').map(Number);
      const horas = partes[0];
      const minutos = partes[1];
      const segundos = partes[2];
      if (!isNaN(horas) && !isNaN(minutos)) {
        fecha.setHours(horas, minutos, !isNaN(segundos) ? segundos : 0, 0);
      }
    }
    return fecha.getTime();
  }

  private tieneGeolocalizacionValida(archivo: Archivo): boolean {
    const geo = archivo.geolocalizacion;
    if (!geo) return false;
    const trimmed = String(geo).trim();
    if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed === 'No disponible' || trimmed === 'Coordenadas inválidas' || trimmed === 'Formato inválido') return false;
    return true;
  }

  /**
   * Asigna coordenadas GPS a todas las fotos sin geolocalización
   * buscando la foto con GPS más cercana en el tiempo (hacia adelante y hacia atrás).
   * Deja los cambios en estado de previsualización para poder guardar o retroceder.
   */
  asignarLocalizacionAuto(): void {
    if (!this.archivos || this.archivos.length === 0) {
      alert('⚠️ No hay archivos en esta actividad para procesar.');
      return;
    }

    const conGeo = this.archivos.filter(a => this.tieneGeolocalizacionValida(a));
    const sinGeo = this.archivos.filter(a => !this.tieneGeolocalizacionValida(a));

    if (sinGeo.length === 0) {
      alert('ℹ️ Todos los archivos de esta actividad ya disponen de localización GPS.');
      return;
    }

    if (conGeo.length === 0) {
      alert('⚠️ No se encontró ningún archivo con coordenadas GPS en esta actividad para usar como referencia.');
      return;
    }

    this.cambiosLocalizacionPendientes = [];

    for (const archivoSinGeo of sinGeo) {
      const tSin = this.getTimestampArchivo(archivoSinGeo);

      // Buscar en conGeo el archivo con menor diferencia absoluta de tiempo
      let mejorRef: Archivo = conGeo[0];
      let menorDiff = Math.abs(tSin - this.getTimestampArchivo(conGeo[0]));

      for (let i = 1; i < conGeo.length; i++) {
        const diff = Math.abs(tSin - this.getTimestampArchivo(conGeo[i]));
        if (diff < menorDiff) {
          menorDiff = diff;
          mejorRef = conGeo[i];
        }
      }

      const diffMinutos = Math.round(menorDiff / 60000);

      this.cambiosLocalizacionPendientes.push({
        archivoId: archivoSinGeo.id,
        nombreArchivo: archivoSinGeo.nombreArchivo,
        horaCaptura: archivoSinGeo.horaCaptura,
        fechaCreacion: archivoSinGeo.fechaCreacion,
        geoOriginal: archivoSinGeo.geolocalizacion,
        geoPropuesta: mejorRef.geolocalizacion!,
        fotoReferenciaNombre: mejorRef.nombreArchivo,
        diferenciaMinutos: diffMinutos
      });

      // Aplicar temporalmente en memoria para previsualización inmediata en la vista
      archivoSinGeo.geolocalizacion = mejorRef.geolocalizacion;
    }

    this.modoAsignandoLocalizacion = true;
    this.cargarDireccionesProgresivamente();
    this.cdr.detectChanges();
  }

  /**
   * Guarda de forma permanente en la base de datos las localizaciones propuestas.
   */
  async guardarCambiosLocalizacion(): Promise<void> {
    if (!this.cambiosLocalizacionPendientes || this.cambiosLocalizacionPendientes.length === 0) {
      this.modoAsignandoLocalizacion = false;
      return;
    }

    this.guardandoLocalizacion = true;
    this.cdr.detectChanges();

    try {
      let actualizados = 0;
      for (const cambio of this.cambiosLocalizacionPendientes) {
        await firstValueFrom(
          this.archivoService.actualizarArchivo(cambio.archivoId, {
            geolocalizacion: cambio.geoPropuesta
          })
        );
        actualizados++;
      }

      alert(`✅ Localización guardada exitosamente en ${actualizados} archivo(s).`);
      this.modoAsignandoLocalizacion = false;
      this.cambiosLocalizacionPendientes = [];
      this.cargarArchivos();
    } catch (error: any) {
      console.error('Error guardando localizaciones:', error);
      alert(`❌ Error al guardar las localizaciones: ${error.message || error}`);
    } finally {
      this.guardandoLocalizacion = false;
      this.cdr.detectChanges();
    }
  }

  /**
   * Descarta la previsualización y restaura las localizaciones originales de las fotos.
   */
  cancelarCambiosLocalizacion(): void {
    // Revertir en memoria las geolocalizaciones propuestas
    for (const cambio of this.cambiosLocalizacionPendientes) {
      const arch = this.archivos.find(a => a.id === cambio.archivoId);
      if (arch) {
        arch.geolocalizacion = cambio.geoOriginal;
      }
    }

    this.modoAsignandoLocalizacion = false;
    this.cambiosLocalizacionPendientes = [];
    this.cdr.detectChanges();
    alert('↩️ Se han descartado los cambios de localización propuestos.');
  }

  // ============================================
  // 📋 MÉTODOS: IMPORTAR DESCRIPCIONES (JSON)
  // ============================================

  abrirModalImportarDescripciones(): void {
    this.jsonDescripcionesInput = '';
    this.elementosDetectadosJson = [];
    this.errorJsonDescripciones = '';
    this.mostrarModalImportarDescripciones = true;
    this.cdr.detectChanges();
  }

  cerrarModalImportarDescripciones(): void {
    this.mostrarModalImportarDescripciones = false;
    this.cdr.detectChanges();
  }

  onJsonDescripcionesInputChange(): void {
    this.errorJsonDescripciones = '';
    this.elementosDetectadosJson = [];

    const texto = this.jsonDescripcionesInput.trim();
    if (!texto) {
      this.cdr.detectChanges();
      return;
    }

    try {
      const parsed = JSON.parse(texto);
      if (!Array.isArray(parsed)) {
        this.errorJsonDescripciones = 'El JSON debe ser un array [ ... ] de elementos.';
        this.cdr.detectChanges();
        return;
      }

      const validos = parsed.filter(item => item && (item.id !== undefined || item.nombreArchivo) && item.descripcion !== undefined);
      if (validos.length === 0) {
        this.errorJsonDescripciones = 'No se detectaron elementos válidos con "id" o "nombreArchivo" y "descripcion".';
      } else {
        this.elementosDetectadosJson = validos;
      }
    } catch (e: any) {
      this.errorJsonDescripciones = 'Sintaxis JSON inválida: ' + (e.message || e);
    }
    this.cdr.detectChanges();
  }

  /**
   * Aplica en memoria las descripciones del JSON para previsualización
   */
  previsualizarDescripcionesJson(): void {
    if (this.elementosDetectadosJson.length === 0) {
      alert('⚠️ No hay descripciones válidas para aplicar.');
      return;
    }

    this.cambiosDescripcionesPendientes = [];

    for (const item of this.elementosDetectadosJson) {
      let archivoEncontrado: Archivo | undefined;
      if (item.id !== undefined) {
        archivoEncontrado = this.archivos.find(a => a.id === Number(item.id));
      }
      if (!archivoEncontrado && item.nombreArchivo) {
        archivoEncontrado = this.archivos.find(a => a.nombreArchivo === item.nombreArchivo);
      }

      if (archivoEncontrado) {
        this.cambiosDescripcionesPendientes.push({
          archivoId: archivoEncontrado.id,
          nombreArchivo: archivoEncontrado.nombreArchivo,
          descOriginal: archivoEncontrado.descripcion,
          descPropuesta: item.descripcion
        });

        // Aplicar temporalmente en memoria
        archivoEncontrado.descripcion = item.descripcion;
      }
    }

    if (this.cambiosDescripcionesPendientes.length === 0) {
      alert('⚠️ Ningún elemento del JSON coincidió con los archivos de esta actividad (por ID o nombre de archivo).');
      return;
    }

    this.mostrarModalImportarDescripciones = false;
    this.modoAsignandoDescripciones = true;
    this.cdr.detectChanges();
  }

  /**
   * Guarda de forma permanente en la base de datos las descripciones propuestas
   */
  async guardarCambiosDescripciones(): Promise<void> {
    if (!this.cambiosDescripcionesPendientes || this.cambiosDescripcionesPendientes.length === 0) {
      this.modoAsignandoDescripciones = false;
      return;
    }

    this.guardandoDescripciones = true;
    this.cdr.detectChanges();

    try {
      const itemsToUpdate = this.cambiosDescripcionesPendientes.map(c => ({
        id: c.archivoId,
        nombreArchivo: c.nombreArchivo,
        descripcion: c.descPropuesta
      }));

      const res = await firstValueFrom(this.archivoService.actualizarDescripcionesMasivas(itemsToUpdate));
      alert(`✅ Se han actualizado las descripciones de ${res?.actualizados ?? itemsToUpdate.length} foto(s) correctamente.`);

      this.modoAsignandoDescripciones = false;
      this.cambiosDescripcionesPendientes = [];
      this.cargarArchivos();
    } catch (error: any) {
      console.error('Error guardando descripciones masivas:', error);
      alert(`❌ Error al guardar las descripciones: ${error.message || error}`);
    } finally {
      this.guardandoDescripciones = false;
      this.cdr.detectChanges();
    }
  }

  /**
   * Descarta la previsualización y restaura las descripciones originales
   */
  cancelarCambiosDescripciones(): void {
    for (const cambio of this.cambiosDescripcionesPendientes) {
      const arch = this.archivos.find(a => a.id === cambio.archivoId);
      if (arch) {
        arch.descripcion = cambio.descOriginal;
      }
    }

    this.modoAsignandoDescripciones = false;
    this.cambiosDescripcionesPendientes = [];
    this.cdr.detectChanges();
    alert('↩️ Se han descartado los cambios de descripción propuestos.');
  }

  // ============================================
  // ✨ MÉTODOS DE ANÁLISIS CON IA (GEMINI VISION + SSE)
  // ============================================

  abrirModalAnalisisIA(modo: 'testigo' | 'batch_total' = 'batch_total'): void {
    this.modoAnalisisIA = modo;
    const savedKey = localStorage.getItem('gemini_api_key') || localStorage.getItem('ia_api_key') || '';
    this.apiKeyGeminiInput = savedKey;
    const savedContexto = localStorage.getItem('contexto_viajeros_ia') || '';
    this.contextoViajeros = savedContexto;
    this.errorAnalisisIA = '';
    this.progresoIA = 0;
    this.clusterActualIA = 0;
    this.totalClustersIA = 0;
    this.totalGeneradosIA = 0;
    this.itemsRecientesIA = [];
    this.estadoTextoIA = '';
    this.grabandoVozViajeros = false;
    this.mensajeErrorVozViajeros = '';
    this.textoEnTiempoRealViajeros = '';
    this.mostrarModalAnalisisIA = true;
    this.cdr.detectChanges();
  }

  cerrarModalAnalisisIA(): void {
    this.detenerDictadoVozViajeros();
    if (this.analizandoConIA) {
      if (!confirm('¿Deseas cancelar el análisis en curso?')) {
        return;
      }
      this.cancelarAnalisisIA();
    }
    this.mostrarModalAnalisisIA = false;
    this.cdr.detectChanges();
  }

  /**
   * Solicita permisos explícitos de micrófono al navegador
   */
  async solicitarPermisosMicrofono(): Promise<void> {
    if (navigator?.mediaDevices?.getUserMedia) {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(track => track.stop());
    }
  }

  /**
   * Inicia o detiene el dictado por voz para el contexto de viajeros
   */
  async toggleDictadoVozViajeros(): Promise<void> {
    this.mensajeErrorVozViajeros = '';

    // 1. Detectar si el navegador bloquea el micrófono por ser HTTP con IP (no localhost/HTTPS)
    const esLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (location.protocol === 'http:' && !esLocal) {
      this.mensajeErrorVozViajeros = '⚠️ Tu navegador bloquea el micrófono en conexiones HTTP con IP (' + location.hostname + '). Accede desde http://localhost:4200/ o usa HTTPS.';
      this.cdr.detectChanges();
      return;
    }

    // 2. Si ya está grabando, detener
    if (this.grabandoVozViajeros) {
      this.detenerDictadoVozViajeros();
      return;
    }

    // 3. Comprobar soporte de Web Speech API
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      this.mensajeErrorVozViajeros = 'Tu navegador no soporta reconocimiento de voz nativo. Por favor usa Google Chrome o Microsoft Edge.';
      this.soportaVozViajeros = false;
      this.cdr.detectChanges();
      return;
    }

    // 4. Solicitar permisos de micrófono al usuario
    try {
      await this.solicitarPermisosMicrofono();
    } catch (permErr: any) {
      console.warn('[Voz] Permisos de micrófono no concedidos:', permErr);
      this.mensajeErrorVozViajeros = 'Permiso de micrófono no concedido. Haz clic en el icono del candado o cámara en la barra de direcciones del navegador y permite el micrófono.';
      this.cdr.detectChanges();
      return;
    }

    // 5. Iniciar la sesión de reconocimiento
    this.grabandoVozViajeros = true;
    this.iniciarInstanciaReconocimientoVoz();
  }

  /**
   * Arranca una instancia fresca de SpeechRecognition
   */
  private iniciarInstanciaReconocimientoVoz(): void {
    if (!this.grabandoVozViajeros) return;

    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    try {
      if (this.recognitionViajeros) {
        try { this.recognitionViajeros.abort(); } catch (e) {}
      }

      this.recognitionViajeros = new SpeechRecognition();
      this.recognitionViajeros.continuous = false; // Más reactivo en Chrome/Edge
      this.recognitionViajeros.interimResults = true;
      this.recognitionViajeros.lang = 'es-ES';
      this.recognitionViajeros.maxAlternatives = 1;

      let textoUltimoFragmento = '';

      this.recognitionViajeros.onstart = () => {
        this.ngZone.run(() => {
          this.mensajeErrorVozViajeros = '';
          this.textoEnTiempoRealViajeros = '';
          this.cdr.detectChanges();
        });
      };

      this.recognitionViajeros.onresult = (event: any) => {
        this.ngZone.run(() => {
          let textoTemporal = '';
          let textoFinal = '';

          for (let i = 0; i < event.results.length; i++) {
            const transcript = event.results[i][0]?.transcript || '';
            if (event.results[i].isFinal) {
              textoFinal += transcript + ' ';
            } else {
              textoTemporal += transcript;
            }
          }

          this.textoEnTiempoRealViajeros = (textoFinal + textoTemporal).trim();

          if (textoFinal.trim()) {
            textoUltimoFragmento = textoFinal.trim();
            this.incorporarTextoViajeros(textoFinal.trim());
            this.textoEnTiempoRealViajeros = '';
          }
          this.cdr.detectChanges();
        });
      };

      this.recognitionViajeros.onerror = (event: any) => {
        this.ngZone.run(() => {
          console.warn('[Voz Viajeros Error]:', event?.error);
          if (event?.error === 'not-allowed') {
            this.mensajeErrorVozViajeros = 'El navegador no tiene permiso para acceder al micrófono.';
            this.grabandoVozViajeros = false;
          } else if (event?.error === 'no-speech') {
            // Silencio detectado, si sigue activo intentamos continuar escuchando
          } else if (event?.error === 'network') {
            this.mensajeErrorVozViajeros = 'Error de red en el servicio de voz de Google. Comprueba tu conexión a internet.';
            this.grabandoVozViajeros = false;
          } else if (event?.error !== 'aborted') {
            this.mensajeErrorVozViajeros = `Aviso de micrófono: ${event?.error || 'error'}`;
            this.grabandoVozViajeros = false;
          }
          this.cdr.detectChanges();
        });
      };

      this.recognitionViajeros.onend = () => {
        this.ngZone.run(() => {
          // Si había texto temporal no consolidado, incorporarlo
          if (this.textoEnTiempoRealViajeros && this.textoEnTiempoRealViajeros !== textoUltimoFragmento) {
            this.incorporarTextoViajeros(this.textoEnTiempoRealViajeros);
            this.textoEnTiempoRealViajeros = '';
          }

          // Si el usuario sigue en modo grabación, rearmar escucha para pausas naturales
          if (this.grabandoVozViajeros && !this.mensajeErrorVozViajeros) {
            setTimeout(() => {
              if (this.grabandoVozViajeros) {
                this.iniciarInstanciaReconocimientoVoz();
              }
            }, 250);
          } else {
            this.grabandoVozViajeros = false;
            this.textoEnTiempoRealViajeros = '';
            this.cdr.detectChanges();
          }
        });
      };

      this.recognitionViajeros.start();

      // Timeout de seguridad: parar después de 30 segundos si no hay interacción
      if (this.timeoutVozViajeros) clearTimeout(this.timeoutVozViajeros);
      this.timeoutVozViajeros = setTimeout(() => {
        if (this.grabandoVozViajeros) {
          this.detenerDictadoVozViajeros();
        }
      }, 30000);

    } catch (err: any) {
      console.error('[Voz Viajeros] Error instanciando SpeechRecognition:', err);
      this.mensajeErrorVozViajeros = 'No se pudo activar el micrófono: ' + (err?.message || err);
      this.grabandoVozViajeros = false;
      this.cdr.detectChanges();
    }
  }

  /**
   * Concatena de forma limpia y legible el texto dictado al contexto existente
   */
  incorporarTextoViajeros(texto: string): void {
    if (!texto || !texto.trim()) return;
    const limpio = texto.trim();
    const previo = (this.contextoViajeros || '').trim();

    if (!previo) {
      this.contextoViajeros = limpio.charAt(0).toUpperCase() + limpio.slice(1);
    } else {
      const separador = previo.endsWith('.') || previo.endsWith('!') || previo.endsWith('?') ? ' ' : '. ';
      this.contextoViajeros = `${previo}${separador}${limpio.charAt(0).toUpperCase() + limpio.slice(1)}`;
    }

    localStorage.setItem('contexto_viajeros_ia', this.contextoViajeros);
  }

  /**
   * Detiene la sesión de dictado de voz
   */
  detenerDictadoVozViajeros(): void {
    this.grabandoVozViajeros = false;
    if (this.timeoutVozViajeros) {
      clearTimeout(this.timeoutVozViajeros);
      this.timeoutVozViajeros = null;
    }
    if (this.recognitionViajeros) {
      try {
        this.recognitionViajeros.stop();
      } catch (e) {}
    }
    this.textoEnTiempoRealViajeros = '';
    this.cdr.detectChanges();
  }

  async iniciarAnalisisIA(): Promise<void> {
    if (!this.actividadId) {
      alert('⚠️ No se ha seleccionado una actividad válida.');
      return;
    }

    if (this.apiKeyGeminiInput) {
      localStorage.setItem('gemini_api_key', this.apiKeyGeminiInput);
    }

    if (this.contextoViajeros) {
      localStorage.setItem('contexto_viajeros_ia', this.contextoViajeros);
    }

    if (!this.apiKeyGeminiInput || !this.apiKeyGeminiInput.trim()) {
      this.errorAnalisisIA = '⚠️ Debes introducir tu clave de API de Gemini en el campo superior para poder realizar el análisis visual.';
      this.analizandoConIA = false;
      this.cdr.detectChanges();
      return;
    }

    this.analizandoConIA = true;
    this.errorAnalisisIA = '';
    this.progresoIA = 0;
    this.clusterActualIA = 0;
    this.totalClustersIA = 0;
    this.itemsRecientesIA = [];
    this.estadoTextoIA = 'Iniciando conexión con el servidor...';
    this.cdr.detectChanges();

    try {
      const payload: any = {
        apiKey: this.apiKeyGeminiInput.trim(),
        modo: this.modoAnalisisIA
      };

      if (this.modoAnalisisIA === 'batch_total' && this.contextoViajeros.trim()) {
        payload.contextoViajeros = this.contextoViajeros.trim();
      }

      const resp = await firstValueFrom(
        this.http.post<any>(`${environment.apiUrl}/api/actividades/${this.actividadId}/analizar-fotos-ia`, payload)
      );

      if (!resp || !resp.jobId) {
        throw new Error('No se recibió identificador del trabajo.');
      }

      this.jobIdIA = resp.jobId;
      this.estadoTextoIA = `Analizando ${resp.totalArchivos} fotos (${this.modoAnalisisIA === 'batch_total' ? 'Visión Total en Lotes' : 'Foto Testigo'})...`;
      this.conectarStreamSSE(this.jobIdIA);
    } catch (err: any) {
      console.error('Error iniciando análisis IA:', err);
      this.analizandoConIA = false;
      this.errorAnalisisIA = err?.error?.error || err.message || 'Error iniciando análisis';
      this.cdr.detectChanges();
    }
  }

  conectarStreamSSE(jobId: string): void {
    if (this.eventSourceIA) {
      this.eventSourceIA.close();
    }

    const sseUrl = `${environment.apiUrl}/api/jobs/${jobId}/stream`;
    this.eventSourceIA = new EventSource(sseUrl);

    this.eventSourceIA.addEventListener('conexion', (event: any) => {
      this.ngZone.run(() => {
        try {
          const datos = JSON.parse(event.data);
          if (datos.totalClusters) this.totalClustersIA = datos.totalClusters;
        } catch (e) {}
        this.cdr.detectChanges();
      });
    });

    this.eventSourceIA.addEventListener('clusters_identificados', (event: any) => {
      this.ngZone.run(() => {
        try {
          const datos = JSON.parse(event.data);
          this.totalClustersIA = datos.totalClusters;
          if (datos.modo === 'batch_total') {
            const rafagas = datos.rafagasDetectadas > 0 ? ` (${datos.rafagasDetectadas} ráfagas continuas deduplicadas)` : '';
            this.estadoTextoIA = `Organizado en ${datos.totalClusters} lotes multimodales para ${datos.totalFotos} fotos${rafagas}.`;
          } else {
            this.estadoTextoIA = `Identificados ${datos.totalClusters} hitos turísticos en ${datos.totalFotos} fotos.`;
          }
        } catch (e) {}
        this.cdr.detectChanges();
      });
    });

    this.eventSourceIA.addEventListener('esperando_cuota', (event: any) => {
      this.ngZone.run(() => {
        try {
          const datos = JSON.parse(event.data);
          this.estadoTextoIA = `⏳ Esperando cuota de API (${datos.segundosEspera}s) para continuar...`;
        } catch (e) {}
        this.cdr.detectChanges();
      });
    });

    this.eventSourceIA.addEventListener('cambio_modelo', (event: any) => {
      this.ngZone.run(() => {
        try {
          const datos = JSON.parse(event.data);
          this.estadoTextoIA = `🔄 ${datos.mensaje || 'Cambiando a modelo de respaldo...'}`;
        } catch (e) {}
        this.cdr.detectChanges();
      });
    });

    this.eventSourceIA.addEventListener('progreso', (event: any) => {
      this.ngZone.run(() => {
        try {
          const datos = JSON.parse(event.data);
          this.progresoIA = datos.progreso;
          this.clusterActualIA = datos.clusterActual;
          this.totalClustersIA = datos.totalClusters;
          this.totalGeneradosIA = datos.totalGenerados;
          if (this.modoAnalisisIA === 'batch_total' || datos.modo === 'batch_total') {
            this.estadoTextoIA = `Procesando lote ${datos.clusterActual} de ${datos.totalClusters} (${datos.totalGenerados} fotos analizadas)...`;
          } else {
            this.estadoTextoIA = `Procesando hito ${datos.clusterActual} de ${datos.totalClusters}...`;
          }
          if (datos.itemsRecientes && datos.itemsRecientes.length > 0) {
            this.itemsRecientesIA = [...datos.itemsRecientes, ...this.itemsRecientesIA].slice(0, 8);
          }
        } catch (e) {}
        this.cdr.detectChanges();
      });
    });

    this.eventSourceIA.addEventListener('completado', (event: any) => {
      this.ngZone.run(() => {
        try {
          const datos = JSON.parse(event.data);
          this.progresoIA = 100;
          this.analizandoConIA = false;
          if (this.eventSourceIA) {
            this.eventSourceIA.close();
            this.eventSourceIA = null;
          }

          if (datos.jsonFinal && Array.isArray(datos.jsonFinal)) {
            this.elementosDetectadosJson = datos.jsonFinal;
            this.mostrarModalAnalisisIA = false;
            // Pasar directamente al flujo de previsualización
            this.previsualizarDescripcionesJson();
          }
        } catch (e) {
          console.error('Error parseando JSON final de IA:', e);
        }
        this.cdr.detectChanges();
      });
    });

    this.eventSourceIA.addEventListener('error', (event: any) => {
      this.ngZone.run(() => {
        console.error('Error en stream SSE:', event);
        try {
          const datos = JSON.parse(event.data);
          this.errorAnalisisIA = datos.error || 'Error durante el análisis';
        } catch (e) {
          this.errorAnalisisIA = 'Error de conexión durante el streaming';
        }
        this.analizandoConIA = false;
        if (this.eventSourceIA) {
          this.eventSourceIA.close();
          this.eventSourceIA = null;
        }
        this.cdr.detectChanges();
      });
    });
  }

  cancelarAnalisisIA(): void {
    if (this.jobIdIA) {
      this.http.post(`${environment.apiUrl}/api/jobs/${this.jobIdIA}/cancelar`, {}).subscribe({
        next: () => console.log('Job cancelado'),
        error: err => console.error('Error cancelando:', err)
      });
    }
    if (this.eventSourceIA) {
      this.eventSourceIA.close();
      this.eventSourceIA = null;
    }
    this.analizandoConIA = false;
    this.estadoTextoIA = 'Análisis cancelado.';
    this.cdr.detectChanges();
  }

  // ============================================
  // ✨ NUEVO MÉTODO: SEPARAR POR DÍAS
  // ============================================

  /**
   * Separa los archivos de la actividad actual en múltiples itinerarios/actividades
   * según las fechas de captura de cada archivo
   */
  separarPorDias(): void {
    if (!this.archivos || this.archivos.length === 0) {
      alert('⚠️ No hay archivos para separar');
      return;
    }

    console.log('\n🔄 =============== SEPARAR POR DÍAS - INICIO ===============');

    // 1️⃣ AGRUPAR ARCHIVOS POR FECHA
    const archivosPorFecha = this.agruparArchivosPorFecha();

    if (archivosPorFecha.size === 0) {
      alert('⚠️ No se encontraron archivos con fechas válidas');
      return;
    }

    if (archivosPorFecha.size === 1) {
      alert('ℹ️ Todos los archivos son del mismo día. No es necesario separarlos.');
      return;
    }

    // 2️⃣ MOSTRAR MODAL DE CONFIRMACIÓN
    const fechasEncontradas = Array.from(archivosPorFecha.keys()).sort();
    const resumen = this.generarResumenSeparacion(archivosPorFecha, fechasEncontradas);

    if (!confirm(resumen)) {
      console.log('❌ Usuario canceló la operación');
      return;
    }

    // 3️⃣ EJECUTAR SEPARACIÓN
    this.ejecutarSeparacion(archivosPorFecha, fechasEncontradas);
  }

  /**
   * Agrupa los archivos por fecha (YYYY-MM-DD)
   */
  private agruparArchivosPorFecha(): Map<string, Archivo[]> {
    const grupos = new Map<string, Archivo[]>();

    this.archivos.forEach(archivo => {
      if (!archivo.fechaCreacion) {
        console.warn(`⚠️ Archivo sin fecha: ${archivo.nombreArchivo}`);
        return;
      }

      // Extraer solo la fecha (YYYY-MM-DD)
      const fecha = archivo.fechaCreacion.split('T')[0];

      if (!grupos.has(fecha)) {
        grupos.set(fecha, []);
      }

      grupos.get(fecha)!.push(archivo);
    });

    console.log(`📊 Archivos agrupados en ${grupos.size} día(s):`);
    grupos.forEach((archivos, fecha) => {
      console.log(`  📅 ${fecha}: ${archivos.length} archivo(s)`);
    });

    return grupos;
  }

  /**
   * Genera el mensaje de confirmación con el resumen de la operación
   */
  private generarResumenSeparacion(
    archivosPorFecha: Map<string, Archivo[]>,
    fechasEncontradas: string[]
  ): string {
    let mensaje = `📅 Se detectaron ${fechasEncontradas.length} días diferentes:\n\n`;

    fechasEncontradas.forEach(fecha => {
      const archivos = archivosPorFecha.get(fecha)!;
      const [año, mes, dia] = fecha.split('-');
      mensaje += `• ${dia}/${mes}/${año}: ${archivos.length} archivo(s)\n`;
    });

    const archivosSinFecha = this.archivos.filter(a => !a.fechaCreacion).length;
    if (archivosSinFecha > 0) {
      mensaje += `\n⚠️ ${archivosSinFecha} archivo(s) sin fecha (se mantendrán en itinerario original)\n`;
    }

    mensaje += `\nEsto creará:\n`;
    mensaje += `✓ ${fechasEncontradas.length} nuevo(s) itinerario(s)\n`;
    mensaje += `✓ ${fechasEncontradas.length} nueva(s) actividad(es)\n`;
    mensaje += `✓ Redistribuirá ${this.archivos.length - archivosSinFecha} archivo(s)\n`;
    mensaje += `\n⚠️ El itinerario y actividad actual se eliminarán\n`;
    mensaje += `\n¿Continuar?`;

    return mensaje;
  }

  /**
   * Ejecuta la separación creando itinerarios, actividades y reasignando archivos
   */
  private async ejecutarSeparacion(
    archivosPorFecha: Map<string, Archivo[]>,
    fechasEncontradas: string[]
  ): Promise<void> {
    try {
      console.log('\n🚀 Iniciando separación...');

      // 1️⃣ OBTENER DATOS DEL ITINERARIO Y ACTIVIDAD ACTUAL
      const itinerarioActual = await this.itinerarioService.getById(this.itinerarioId).toPromise();

      if (!itinerarioActual) {
        throw new Error('No se pudo obtener el itinerario actual');
      }

      console.log('📋 Itinerario actual:', itinerarioActual);

      // 2️⃣ CREAR NUEVOS ITINERARIOS Y ACTIVIDADES
      const nuevasAsignaciones: { fecha: string; itinerarioId: number; actividadId: number; archivos: Archivo[] }[] = [];

      for (const fecha of fechasEncontradas) {
        const archivosDelDia = archivosPorFecha.get(fecha)!;

        // Calcular hora de inicio y fin del día
        const horas = archivosDelDia
          .map(a => a.horaCaptura || '00:00')
          .sort();

        const horaInicio = horas[0] || '00:00';
        const horaFin = horas[horas.length - 1] || '23:59';

        console.log(`\n📅 Procesando día: ${fecha}`);
        console.log(`  ⏰ Rango horario: ${horaInicio} - ${horaFin}`);

        // 2.1 - CREAR ITINERARIO
        const nuevoItinerario: Omit<Itinerario, 'id'> = {
          viajePrevistoId: this.viajePrevistoId,
          fechaInicio: fecha,
          fechaFin: fecha,
          duracionDias: 1,
          destinosPorDia: itinerarioActual.destinosPorDia || '',
          descripcionGeneral: itinerarioActual.descripcionGeneral || '',
          horaInicio: '00:00',
          horaFin: '23:59',
          climaGeneral: itinerarioActual.climaGeneral,
          tipoDeViaje: itinerarioActual.tipoDeViaje
        };

        const resultadoItinerario = await this.itinerarioService.crearItinerario(nuevoItinerario).toPromise();
        const nuevoItinerarioId = resultadoItinerario!.id;

        console.log(`  ✅ Itinerario creado con ID: ${nuevoItinerarioId}`);

        // 2.2 - CREAR ACTIVIDAD
        const [año, mes, dia] = fecha.split('-');
        const fechaFormateada = `${dia}/${mes}/${año}`;

        const nuevaActividad: Omit<Actividad, 'id'> = {
          viajePrevistoId: this.viajePrevistoId,
          itinerarioId: nuevoItinerarioId,
          tipoActividadId: 1, // Puedes ajustar esto según tu lógica
          nombre: `Día en ${itinerarioActual.destinosPorDia} - ${fechaFormateada}`,
          descripcion: `Actividad generada automáticamente al separar por días`,
          horaInicio: horaInicio,
          horaFin: horaFin
        };

        const resultadoActividad = await this.actividadService.crearActividad(nuevaActividad).toPromise();
        const nuevaActividadId = resultadoActividad!.id;

        console.log(`  ✅ Actividad creada con ID: ${nuevaActividadId}`);

        nuevasAsignaciones.push({
          fecha,
          itinerarioId: nuevoItinerarioId,
          actividadId: nuevaActividadId,
          archivos: archivosDelDia
        });
      }

      // 3️⃣ REASIGNAR ARCHIVOS A NUEVAS ACTIVIDADES
      console.log('\n📦 Reasignando archivos...');

      for (const asignacion of nuevasAsignaciones) {
        console.log(`\n📅 ${asignacion.fecha}: Reasignando ${asignacion.archivos.length} archivo(s) a actividad ${asignacion.actividadId}`);

        for (const archivo of asignacion.archivos) {
          await this.archivoService.actualizarArchivo(archivo.id, {
            actividadId: asignacion.actividadId
          }).toPromise();

          console.log(`  ✅ Archivo ${archivo.id} reasignado`);
        }
      }

      // 4️⃣ ELIMINAR ACTIVIDAD ORIGINAL (los archivos ya están reasignados)
      console.log('\n🗑️ Eliminando actividad original...');
      await this.actividadService.eliminarActividad(this.actividadId).toPromise();
      console.log('✅ Actividad original eliminada');

      // 5️⃣ ELIMINAR ITINERARIO ORIGINAL (ya está vacío)
      console.log('🗑️ Eliminando itinerario original...');
      await this.itinerarioService.eliminarItinerario(this.itinerarioId).toPromise();
      console.log('✅ Itinerario original eliminado');

      // 6️⃣ MOSTRAR RESULTADO Y REDIRIGIR
      alert(`✅ Separación completada exitosamente\n\n` +
        `📊 Resumen:\n` +
        `• ${nuevasAsignaciones.length} itinerario(s) creado(s)\n` +
        `• ${nuevasAsignaciones.length} actividad(es) creada(s)\n` +
        `• ${this.archivos.length} archivo(s) redistribuido(s)\n\n` +
        `Redirigiendo a la lista de itinerarios...`);

      console.log('\n✅ =============== SEPARACIÓN COMPLETADA ===============\n');

      // Redirigir a la lista de itinerarios del viaje
      this.router.navigate(['/itinerarios', this.viajePrevistoId]);

    } catch (error: any) {
      console.error('\n❌ =============== ERROR EN SEPARACIÓN ===============');
      console.error('Error:', error);

      alert(`❌ Error durante la separación:\n\n${error.message || error}\n\n` +
        `La operación se ha detenido. Revisa la consola para más detalles.`);
    }
  }

}
