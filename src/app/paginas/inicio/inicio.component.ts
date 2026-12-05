import { Component, OnInit } from '@angular/core';
import { RouterModule, Router } from '@angular/router';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpEventType } from '@angular/common/http';
import { timeout, catchError } from 'rxjs/operators';
import { throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { TarjetaActividadComponent } from '../../componentes/tarjeta-actividad/tarjeta-actividad.component';

@Component({
  selector: 'app-inicio',
  standalone: true,
  imports: [RouterModule, CommonModule, FormsModule, TarjetaActividadComponent],
  templateUrl: './inicio.component.html',
  styleUrls: ['./inicio.component.scss'],
  styles: [`
    .video-alert {
      background: #f8f9fa;
      border: 1px solid #e9ecef;
      border-radius: 8px;
      padding: 1rem;
      margin: 1rem 0;
    }
    
    .alert-content {
      display: flex;
      gap: 1rem;
      margin-bottom: 1rem;
      
      &.success {
        .icon { background: #d4edda; }
        h4 { color: #155724; }
      }
      
      &.ignored {
        .icon { background: #fff3cd; }
        h4 { color: #856404; }
      }
    }
    
    .icon {
      font-size: 1.5rem;
      background: #e2e3e5;
      width: 40px;
      height: 40px;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 50%;
    }
    
    h4 { margin: 0 0 0.25rem 0; font-size: 1rem; }
    p { margin: 0; font-size: 0.9rem; color: #6c757d; }
    code { background: #e9ecef; padding: 2px 4px; border-radius: 4px; font-size: 0.85rem; }
    
    .video-actions {
      display: flex;
      gap: 0.5rem;
    }
    
    .btn-video {
      background: #6c757d;
      color: white;
      flex: 2;
      padding: 0.5rem;
      border-radius: 6px;
      border: none;
      cursor: pointer;
      &:hover { background: #5a6268; }
    }
    
    .btn-ignore {
      background: transparent;
      border: 1px solid #ced4da;
      color: #6c757d;
      flex: 1;
      padding: 0.5rem;
      border-radius: 6px;
      cursor: pointer;
      &:hover { background: #e9ecef; color: #495057; }
    }
  `]
})
export class InicioComponent implements OnInit {
  mensajeBienvenida = "¡Bienvenido a la aplicación de recuerdos de viajes!";

  // ✅ USAR ENVIRONMENT (ya no agregamos /api porque las rutas del backend no lo tienen)
  private readonly API_URL = environment.apiUrl;

  // Estado de importación
  mostrarModalImport = false;
  viajesExistentesCoincidentes: any[] = [];
  viajeExistenteSeleccionadoId: number | null = null;
  modoImportacion: 'anadir_actividad' | 'crear_viaje' = 'crear_viaje';

  importando = false;
  progresoSubida = 0;
  mensajeProgreso = '';

  // Opciones de fusión GPX Híbrido (Xiaomi + AudioPhotoApp Dynamics)
  mostrarOpcionHibrida = false;
  modoGpxImportacion: 'hibrido' | 'reloj' | 'audiofoto' = 'hibrido';
  resumenTramosTransporte = '';

  // Datos del modal de configuración
  destinoViaje = '';
  tipoActividadId: number | null = null;
  tiposActividad: any[] = [];

  // Archivos seleccionados
  archivosSeleccionados: File[] = [];
  manifestData: any = null;

  // Manejo de videos (Carpeta adicional)
  videosRequeridos = false;
  videosSeleccionados = false;
  ignorarVideos = false;
  archivosVideo: File[] = [];

  // Modo Dynamics y extracción MTP
  videosExtraidosMtp: any[] = [];
  buscandoVideosMtp = false;
  mensajeMtp = '';
  origenVideos = '';

  constructor(
    private http: HttpClient,
    private router: Router
  ) {
    // 🔍 Log para verificar la URL correcta
    console.log('🔗 [InicioComponent] API_URL configurada:', this.API_URL);
  }

  ngOnInit() {
    this.cargarTiposActividad();
  }

  // ====================================================================
  // CARGAR TIPOS DE ACTIVIDAD
  // ====================================================================

  /**
   * Carga los tipos de actividad disponibles desde el backend
   */
  cargarTiposActividad() {
    const url = `${this.API_URL}/tipos-actividad`;
    console.log('📡 [cargarTiposActividad] Petición a:', url);

    this.http.get<any[]>(url).subscribe({
      next: (tipos) => {
        this.tiposActividad = tipos;
        console.log('✅ Tipos de actividad cargados:', tipos.length);
        if (!this.tipoActividadId && this.tiposActividad.length > 0) {
          const preferido = this.tiposActividad.find((t: any) => 
            /senderismo|caminar|paseo|ruta/i.test(t.nombre)
          ) || this.tiposActividad[0];
          this.tipoActividadId = preferido.id;
        }
      },
      error: (error) => {
        console.error('❌ Error cargando tipos de actividad:', error);
        console.error('🔗 URL que falló:', url);
        // Tipos por defecto si falla
        this.tiposActividad = [
          { id: 1, nombre: 'Senderismo' },
          { id: 2, nombre: 'Conducir' },
          { id: 3, nombre: 'Ciclismo' }
        ];
        if (!this.tipoActividadId) {
          this.tipoActividadId = 1;
        }
      }
    });
  }

  /**
   * Determina si el manifiesto cargado corresponde a una ruta en Modo Dynamics
   */
  esModoDynamics(): boolean {
    if (!this.manifestData) return false;
    return this.manifestData.metadatos_maestros?.origen === 'AudioPhotoApp_Dynamics' ||
           this.manifestData.estadisticas?.fuente === 'AudioPhotoApp_Dynamics' ||
           (typeof this.manifestData.nombre === 'string' && this.manifestData.nombre.startsWith('Recorrido_Dynamics_')) ||
           (typeof this.manifestData.viaje_id === 'string' && this.manifestData.viaje_id.startsWith('Recorrido_Dynamics_'));
  }

  /**
   * Extrae la fecha de referencia del recorrido en formato YYYYMMDD
   */
  obtenerFechaTracking(): string | null {
    if (!this.manifestData) return null;
    const matchNombre = this.manifestData.nombre?.match(/(\d{8})/);
    if (matchNombre) return matchNombre[1];

    const matchViaje = this.manifestData.viaje_id?.match(/(\d{8})/);
    if (matchViaje) return matchViaje[1];

    const fStr = this.manifestData.fecha || this.manifestData.metadatos_maestros?.fecha_inicio || this.manifestData.estadisticas?.fecha;
    if (fStr) {
      const matchYMD = fStr.match(/(\d{4})[-/](\d{2})[-/](\d{2})/);
      if (matchYMD) return `${matchYMD[1]}${matchYMD[2]}${matchYMD[3]}`;
      const matchDMY = fStr.match(/(\d{2})[-/](\d{2})[-/](\d{4})/);
      if (matchDMY) return `${matchDMY[3]}${matchDMY[2]}${matchDMY[1]}`;
    }
    return null;
  }

  /**
   * Intenta extraer vídeos de Modo Dynamics desde el dispositivo MTP vía backend
   */
  async extraerVideosMtpDynamics(): Promise<boolean> {
    this.buscandoVideosMtp = true;
    this.mensajeMtp = 'Buscando vídeos en el dispositivo móvil (DCIM/AudioPhotoApp/videos)...';

    const fechaTracking = this.obtenerFechaTracking();
    const videosEnManifest = this.manifestData?.multimedia
      ?.filter((m: any) => m.tipo === 'video')
      .map((m: any) => m.nombre.toLowerCase()) || [];

    try {
      const url = `${this.API_URL}/mtp/extraer-videos-dynamics`;
      const res: any = await this.http.post(url, {
        fecha: fechaTracking,
        nombresManifest: videosEnManifest
      }).toPromise();

      this.buscandoVideosMtp = false;

      if (res && res.success && res.videos && res.videos.length > 0) {
        this.videosExtraidosMtp = res.videos;
        this.videosSeleccionados = true;
        this.origenVideos = res.videos[0]?.origen || 'DCIM/AudioPhotoApp/videos';
        this.mensajeMtp = `✅ Se extrajeron automáticamente ${res.videos.length} vídeos desde ${this.origenVideos}`;
        console.log('📹 [MTP DYNAMICS]', this.mensajeMtp, res.videos);
        return true;
      } else {
        this.mensajeMtp = res?.mensaje || 'No se pudieron extraer vídeos automáticamente desde el móvil. Puedes seleccionarlos manualmente.';
        console.warn('⚠️ [MTP DYNAMICS]', this.mensajeMtp);
        return false;
      }
    } catch (err: any) {
      this.buscandoVideosMtp = false;
      this.mensajeMtp = 'No se pudo comunicar con el servicio MTP. Puedes conectar el móvil por USB o seleccionar los vídeos manualmente.';
      console.warn('⚠️ [MTP DYNAMICS] Error invocando servicio MTP:', err);
      return false;
    }
  }

  // ====================================================================
  // IMPORTACIÓN DESDE MÓVIL
  // ====================================================================

  /**
   * Inicia el proceso de importación desde móvil
   * Abre selector de carpeta usando File System Access API
   */
  async importarDesdeMovil() {
    console.log('📂 Iniciando importación desde móvil...');

    try {
      // Crear input file temporal con webkitdirectory
      const input = document.createElement('input');
      input.type = 'file';
      (input as any).webkitdirectory = true;
      input.multiple = true;

      // Promesa para manejar la selección
      const filesPromise = new Promise<FileList | null>((resolve) => {
        input.onchange = () => resolve(input.files);
        input.oncancel = () => resolve(null);
      });

      // Abrir selector
      input.click();

      // Esperar selección
      const files = await filesPromise;

      if (!files || files.length === 0) {
        console.log('ℹ️ Usuario canceló la selección');
        return;
      }

      console.log(`📁 Carpeta seleccionada con ${files.length} archivos`);

      // Convertir FileList a Array
      this.archivosSeleccionados = Array.from(files);

      // Buscar manifest.json
      const manifestFile = this.archivosSeleccionados.find(f => f.name === 'manifest.json');

      if (!manifestFile) {
        alert('❌ La carpeta seleccionada no contiene manifest.json\n\nAsegúrate de seleccionar una carpeta exportada desde AudioPhotoApp.');
        return;
      }

      // Leer manifest
      const manifestText = await manifestFile.text();
      this.manifestData = JSON.parse(manifestText);

      console.log('✅ Manifest cargado:', this.manifestData.nombre);

      // Limpiar estados de video previos
      this.videosExtraidosMtp = [];
      this.archivosVideo = [];
      this.mensajeMtp = '';
      this.origenVideos = '';

      // Verificar si el viaje tiene videos
      const hayVideos = (this.manifestData.multimedia && this.manifestData.multimedia.some((m: any) => m.tipo === 'video')) ||
                        (this.manifestData.estadisticas?.num_videos > 0) ||
                        (this.manifestData.estadisticas?.numeroVideos > 0) ||
                        (this.manifestData.estadisticas?.videos > 0) ||
                        (this.manifestData.metadatos_maestros?.total_videos > 0);

      if (hayVideos) {
        this.videosRequeridos = true;
        this.videosSeleccionados = false;
        console.log('📹 El viaje contiene videos.');

        if (this.esModoDynamics()) {
          console.log('⚡ Modo Dynamics detectado: buscando vídeos en DCIM/AudioPhotoApp/videos del móvil.');
          await this.extraerVideosMtpDynamics();
        } else {
          // Sistema clásico: comprobar si los vídeos ya están en la carpeta seleccionada
          const videosEnCarpeta = this.archivosSeleccionados.filter(f => f.name.toLowerCase().endsWith('.mp4'));
          if (videosEnCarpeta.length > 0) {
            console.log(`✅ ${videosEnCarpeta.length} vídeos encontrados en la carpeta seleccionada`);
            this.archivosVideo = videosEnCarpeta;
            this.videosSeleccionados = true;
            this.origenVideos = 'Carpeta de la ruta (sistema clásico)';
          }
        }
      } else {
        this.videosRequeridos = false;
      }

      // Autocompletar destino
      if (this.manifestData?.destino) {
        this.destinoViaje = this.manifestData.destino;
      } else if (this.manifestData?.nombre) {
        const cleanNombre = this.manifestData.nombre.replace(/^Recorrido_(?:Dynamics_)?\d+_\d+/i, '').replace(/_/g, ' ').trim();
        this.destinoViaje = cleanNombre || 'España';
      } else {
        this.destinoViaje = 'España';
      }

      // Preseleccionar tipo de actividad si no está seleccionado
      if (!this.tipoActividadId && this.tiposActividad.length > 0) {
        const preferido = this.tiposActividad.find((t: any) => 
          /senderismo|caminar|paseo|ruta/i.test(t.nombre)
        ) || this.tiposActividad[0];
        this.tipoActividadId = preferido.id;
      }

      // Buscar si ya existe algún viaje coincidente para la fecha del recorrido
      this.viajesExistentesCoincidentes = [];
      this.viajeExistenteSeleccionadoId = null;
      this.modoImportacion = 'crear_viaje';

      try {
        const fechaStr = this.obtenerFechaTracking();
        const fechaIso = fechaStr && fechaStr.length === 8 ? `${fechaStr.slice(0, 4)}-${fechaStr.slice(4, 6)}-${fechaStr.slice(6, 8)}` : null;

        if (fechaIso) {
          const todosViajes: any = await this.http.get(`${this.API_URL}/viajes`).toPromise();
          if (Array.isArray(todosViajes) && todosViajes.length > 0) {
            this.viajesExistentesCoincidentes = todosViajes.filter((v: any) => {
              const fIni = v.fecha_inicio ? v.fecha_inicio.split('T')[0] : '';
              const fFin = v.fecha_fin ? v.fecha_fin.split('T')[0] : '';
              return (fIni && fFin && fIni <= fechaIso && fechaIso <= fFin) || fIni === fechaIso || fFin === fechaIso;
            });

            if (this.viajesExistentesCoincidentes.length > 0) {
              this.modoImportacion = 'anadir_actividad';
              this.viajeExistenteSeleccionadoId = this.viajesExistentesCoincidentes[0].id;
              if (this.viajesExistentesCoincidentes[0].destino) {
                this.destinoViaje = this.viajesExistentesCoincidentes[0].destino;
              }
              console.log(`🎯 [Importar] Se detectaron ${this.viajesExistentesCoincidentes.length} viajes existentes para ${fechaIso}. Seleccionado: ${this.viajesExistentesCoincidentes[0].nombre}`);
            }
          }
        }
      } catch (errViajes) {
        console.warn('⚠️ No se pudieron consultar viajes existentes:', errViajes);
      }

      // Detectar si hay GPX del reloj Xiaomi
      const watchGpx = this.archivosSeleccionados.find(f => {
        const b = f.name.toLowerCase();
        return b === 'recorrido_reloj.gpx' || b === 'recorrido_mifitness.gpx';
      });

      // Detectar tramos de transporte distintos de caminar en Modo Dynamics
      const desglose = this.manifestData?.estadisticas?.desgloseTransporte || 
                       this.manifestData?.estadisticas?.desglose_transporte || 
                       this.manifestData?.desgloseTransporte || 
                       this.manifestData?.desglose_transporte || [];

      const tramosNoCaminar = Array.isArray(desglose) ? desglose.filter((d: any) => {
        const tipo = (d.tipo || d.id || d.profileId || d.nombre || '').toLowerCase();
        return tipo && !['walking', 'caminar', 'running', 'correr', 'fitness', 'a pie', 'a_pie', 'pie', 'walk'].includes(tipo);
      }) : [];

      if (watchGpx && this.esModoDynamics() && tramosNoCaminar.length > 0) {
        this.mostrarOpcionHibrida = true;
        this.modoGpxImportacion = 'hibrido';
        this.resumenTramosTransporte = tramosNoCaminar.map((t: any) => t.nombre || t.tipo).join(', ');
        console.log(`🔀 [Modo Dynamics] Detectados tramos de transporte (${this.resumenTramosTransporte}) y GPX de Reloj Xiaomi. Mostrando opción de ruta híbrida.`);
      } else {
        this.mostrarOpcionHibrida = false;
        this.modoGpxImportacion = watchGpx ? 'reloj' : 'audiofoto';
        this.resumenTramosTransporte = '';
      }

      // Mostrar modal de configuración
      this.mostrarModalImport = true;

    } catch (error: any) {
      console.error('❌ Error seleccionando carpeta:', error);
      alert(`Error al acceder a la carpeta: ${error.message}`);
    }
  }

  /**
   * Permite seleccionar la carpeta de videos (DCIM/AudioPhotoApp/videos)
   */
  async seleccionarCarpetaVideos() {
    console.log('📂 Seleccionando carpeta de videos...');
    try {
      const input = document.createElement('input');
      input.type = 'file';
      (input as any).webkitdirectory = true;
      input.multiple = true;

      const filesPromise = new Promise<FileList | null>((resolve) => {
        input.onchange = () => resolve(input.files);
        input.oncancel = () => resolve(null);
      });

      input.click();
      const files = await filesPromise;

      if (!files || files.length === 0) {
        return;
      }

      // Filtrar solo videos MP4
      const allMp4 = Array.from(files).filter(f => f.name.toLowerCase().endsWith('.mp4'));

      // ✅ LOGICA ROBUSTA DE FILTRADO
      // 1. Extraer fecha del tracking desde el nombre del manifest (ej: "Recorrido_20260217" -> "20260217")
      const matchFecha = this.manifestData.nombre?.match(/(\d{8})/);
      const fechaTracking = matchFecha ? matchFecha[1] : null;

      // 2. Obtener nombres de videos del manifest para comparación (sin extensión)
      const videosEnManifest = this.manifestData.multimedia
        ?.filter((m: any) => m.tipo === 'video')
        .map((m: any) => m.nombre.toLowerCase()) || [];

      console.log(`🎯 Fecha de referencia: ${fechaTracking}`);
      console.log(`📋 Videos en manifest: ${videosEnManifest.length}`);
      console.log(`📂 Videos totales en carpeta: ${allMp4.length}`);

      // 3. Extraer franja horaria real del itinerario
      let minTrackingTime = Number.MAX_SAFE_INTEGER;
      let maxTrackingTime = 0;

      const gpxFile = this.archivosSeleccionados.find(f => f.name.toLowerCase().endsWith('.gpx'));
      if (gpxFile) {
        try {
          const textoGpx = await gpxFile.text();
          const regex = /<time>(.*?)<\/time>/g;
          let match;
          while ((match = regex.exec(textoGpx)) !== null) {
            const dateVal = new Date(match[1]).getTime();
            if (!isNaN(dateVal)) {
              minTrackingTime = Math.min(minTrackingTime, dateVal);
              maxTrackingTime = Math.max(maxTrackingTime, dateVal);
            }
          }
        } catch (e) {
          console.error("Error leyendo GPX para franja horaria", e);
        }
      }

      // Fallback a los metadatos de multimedia si GPX falla o no tiene timestamps
      if (minTrackingTime === Number.MAX_SAFE_INTEGER && this.manifestData.multimedia?.length > 0) {
        this.manifestData.multimedia.forEach((m: any) => {
          const matchTime = m.nombre?.match(/\d{8}_(\d{6})/);
          if (matchTime && fechaTracking) {
            const año = parseInt(fechaTracking.substring(0, 4));
            const mes = parseInt(fechaTracking.substring(4, 6)) - 1;
            const dia = parseInt(fechaTracking.substring(6, 8));
            const hr = parseInt(matchTime[1].substring(0, 2));
            const min = parseInt(matchTime[1].substring(2, 4));
            const sec = parseInt(matchTime[1].substring(4, 6));
            const dateVal = new Date(año, mes, dia, hr, min, sec).getTime();
            minTrackingTime = Math.min(minTrackingTime, dateVal);
            maxTrackingTime = Math.max(maxTrackingTime, dateVal);
          }
        });
      }

      // Si obtuvimos una franja válida, aplicar un margen de 30 minutos
      if (minTrackingTime !== Number.MAX_SAFE_INTEGER) {
        minTrackingTime -= 30 * 60 * 1000;
        maxTrackingTime += 30 * 60 * 1000;
        console.log(`⏳ Franja horaria detectada: ${new Date(minTrackingTime).toLocaleTimeString()} - ${new Date(maxTrackingTime).toLocaleTimeString()}`);
      } else {
        // Rango infinito si no hay datos horarios
        minTrackingTime = 0;
        maxTrackingTime = Number.MAX_SAFE_INTEGER;
        console.log(`⏳ Sin franja horaria estricta, usando todo el día.`);
      }

      const videosDentro: File[] = [];
      const videosFuera: File[] = [];

      allMp4.forEach(file => {
        const nombre = file.name.toLowerCase();
        const basename = nombre.replace(/\.[^.]+$/, '');

        // B. COINCIDENCIA POR LISTA DEL MANIFEST (Basename) -> Va directo a Dentro
        if (videosEnManifest.some((v: string) => basename.includes(v) || v.includes(basename))) {
          console.log(`✅ [DENTRO] Coincidencia por MANIFEST: ${file.name}`);
          videosDentro.push(file);
          return;
        }

        // Obtener fecha del archivo
        const matchFechaArchivo = nombre.match(/(\d{8})/);
        const fechaEnNombre = matchFechaArchivo ? matchFechaArchivo[1] : null;

        // Comprobación de que pertenezca al día del Itinerario
        let fechaCoincide = false;
        if (fechaEnNombre && fechaTracking) {
            fechaCoincide = (fechaEnNombre === fechaTracking);
        } else if (!fechaEnNombre && fechaTracking) {
            const fechaMod = new Date(file.lastModified);
            const y = fechaMod.getFullYear();
            const m = String(fechaMod.getMonth() + 1).padStart(2, '0');
            const d = String(fechaMod.getDate()).padStart(2, '0');
            const fechaModStr = `${y}${m}${d}`;
            fechaCoincide = (fechaModStr === fechaTracking);
        }

        if (!fechaCoincide) {
          // Si el nombre tiene fecha y no cuadra, abortar para este archivo.
          if (fechaEnNombre && fechaTracking && fechaEnNombre !== fechaTracking) {
            console.log(`❌ DESCARTADO (Fecha incorrecta): ${file.name}`);
          }
          return; 
        }

        // Determinar la hora en epoch local
        let fileTimeMs: number | null = null;
        const matchHoraArchivo = nombre.match(/\d{8}_(\d{6})/);
        if (matchHoraArchivo && fechaTracking) {
            const año = parseInt(fechaTracking.substring(0, 4));
            const mes = parseInt(fechaTracking.substring(4, 6)) - 1;
            const dia = parseInt(fechaTracking.substring(6, 8));
            const hr = parseInt(matchHoraArchivo[1].substring(0, 2));
            const min = parseInt(matchHoraArchivo[1].substring(2, 4));
            const sec = parseInt(matchHoraArchivo[1].substring(4, 6));
            fileTimeMs = new Date(año, mes, dia, hr, min, sec).getTime();
        } else {
            fileTimeMs = new Date(file.lastModified).getTime();
        }

        // Dividir por pertenencia a la franja estricta
        if (fileTimeMs !== null && fileTimeMs >= minTrackingTime && fileTimeMs <= maxTrackingTime) {
            console.log(`✅ [DENTRO] Horario coincidente: ${file.name}`);
            videosDentro.push(file);
        } else {
            console.log(`⚠️ [FUERA] Horario externo: ${file.name}`);
            videosFuera.push(file);
        }
      });
      
      // Control de Interacción con Usuario
      if (videosFuera.length > 0) {
        let msg = `ℹ️ Análisis de vídeos para el día seleccionado:\n\n`;
        msg += `✔️ Se han encontrado ${videosDentro.length} vídeos dentro del horario del itinerario.\n`;
        msg += `⚠️ Se han encontrado ${videosFuera.length} vídeos del mismo día pero fuera del horario del itinerario.\n\n`;
        msg += `¿Quieres incorporar también los vídeos fuera del horario?`;
        
        if (confirm(msg)) {
           this.archivosVideo = [...videosDentro, ...videosFuera];
        } else {
           this.archivosVideo = videosDentro;
        }
      } else if (videosDentro.length === 0 && allMp4.length > 0) {
        const confirmar = confirm(`⚠️ No se detectaron videos del día ${fechaTracking || ''} en la carpeta.\n\n¿Quieres usar TODOS los videos (${allMp4.length}) de todos modos?`);
        if (confirmar) {
          this.archivosVideo = allMp4;
        } else {
          return;
        }
      } else {
        this.archivosVideo = videosDentro;
      }

      this.videosSeleccionados = true;
      console.log(`✅ ${this.archivosVideo.length} videos listos para subir.`);

    } catch (error: any) {
      console.error('❌ Error seleccionando carpeta de videos:', error);
    }
  }

  // ====================================================================
  // MODAL DE CONFIGURACIÓN
  // ====================================================================

  /**
   * Cierra el modal y cancela la importación
   */
  cancelarImportacion() {
    this.mostrarModalImport = false;
    this.archivosSeleccionados = [];
    this.manifestData = null;
    this.destinoViaje = '';
    this.tipoActividadId = null;
    this.videosRequeridos = false;
    this.videosSeleccionados = false;
    this.ignorarVideos = false;
    this.archivosVideo = [];
    this.videosExtraidosMtp = [];
    this.buscandoVideosMtp = false;
    this.mensajeMtp = '';
    this.origenVideos = '';
    this.viajesExistentesCoincidentes = [];
    this.viajeExistenteSeleccionadoId = null;
    this.modoImportacion = 'crear_viaje';
    this.mostrarOpcionHibrida = false;
    this.modoGpxImportacion = 'hibrido';
    this.resumenTramosTransporte = '';
  }

  /**
   * Confirma la importación y procesa los archivos
   */
  async confirmarImportacion() {
    // Validar y autocompletar campos
    if (!this.destinoViaje || !this.destinoViaje.trim()) {
      this.destinoViaje = 'España';
    }

    if (!this.tipoActividadId) {
      if (this.tiposActividad && this.tiposActividad.length > 0) {
        const preferido = this.tiposActividad.find((t: any) => 
          /senderismo|caminar|paseo|ruta/i.test(t.nombre)
        ) || this.tiposActividad[0];
        this.tipoActividadId = preferido.id;
      } else {
        this.tipoActividadId = 1;
      }
    }

    console.log('🚀 Iniciando subida de archivos...');

    this.importando = true;
    this.progresoSubida = 0;
    this.mensajeProgreso = 'Preparando archivos...';

    try {
      // ✅ NUEVO: Debug de archivos ANTES de crear FormData
      console.log('\n🔍 =============== ANÁLISIS DE ARCHIVOS A ENVIAR ===============');
      console.log(`📦 Total de archivos seleccionados: ${this.archivosSeleccionados.length}`);

      // Contar por tipo
      const gpxFiles = this.archivosSeleccionados.filter(f => f.name.toLowerCase().endsWith('.gpx'));
      const pngFiles = this.archivosSeleccionados.filter(f => f.name.toLowerCase().endsWith('.png'));
      const jpgFiles = this.archivosSeleccionados.filter(f => f.name.toLowerCase().endsWith('.jpg'));
      const mp4Files = this.archivosSeleccionados.filter(f => f.name.toLowerCase().endsWith('.mp4'));
      const wavFiles = this.archivosSeleccionados.filter(f => f.name.toLowerCase().endsWith('.wav'));
      const jsonFiles = this.archivosSeleccionados.filter(f => f.name.toLowerCase().endsWith('.json'));

      console.log('📊 Resumen por tipo:');
      console.log(`  📍 GPX: ${gpxFiles.length}`);
      console.log(`  🗺️ PNG: ${pngFiles.length}`);
      console.log(`  📸 JPG: ${jpgFiles.length}`);
      console.log(`  🎥 MP4: ${mp4Files.length}`);
      console.log(`  🎤 WAV: ${wavFiles.length}`);
      console.log(`  📋 JSON: ${jsonFiles.length}`);

      console.log('\n📍 DETALLE DE ARCHIVOS GPX:');
      gpxFiles.forEach((f, idx) => {
        const relativePath = (f as any).webkitRelativePath || f.name;
        console.log(`  [${idx + 1}] ${relativePath} (${(f.size / 1024).toFixed(2)} KB)`);
      });

      console.log('\n🗺️ DETALLE DE ARCHIVOS PNG:');
      pngFiles.forEach((f, idx) => {
        const relativePath = (f as any).webkitRelativePath || f.name;
        console.log(`  [${idx + 1}] ${relativePath} (${(f.size / 1024).toFixed(2)} KB)`);
      });

      console.log('\n===============================================\n');

      // Crear FormData
      const formData = new FormData();
      formData.append('destino', this.destinoViaje);
      formData.append('tipoActividadId', String(this.tipoActividadId || 1));

      // Si se seleccionó añadir a viaje existente, enviar viajeId
      if (this.modoImportacion === 'anadir_actividad' && this.viajeExistenteSeleccionadoId) {
        formData.append('viajeId', this.viajeExistenteSeleccionadoId.toString());
        console.log(`📌 [Importar] Vinculando actividad a viaje existente ID: ${this.viajeExistenteSeleccionadoId}`);
      }

      // Si se extrajeron vídeos por MTP en Modo Dynamics, enviarlos
      if (this.videosExtraidosMtp && this.videosExtraidosMtp.length > 0) {
        formData.append('videosMtpExtraidos', JSON.stringify(this.videosExtraidosMtp));
      }

      // Modo de importación GPX (Híbrido vs Solo Reloj)
      if (this.mostrarOpcionHibrida) {
        formData.append('modoGpxImportacion', this.modoGpxImportacion);
        console.log(`🔀 [Importar] Modo de fusión GPX enviado: ${this.modoGpxImportacion}`);
      }

      // Añadir todos los archivos CON su ruta relativa preservada
      // COMBINAR ARCHIVOS: Exportación + Videos (si los hay)
      const todosLosArchivos = [...this.archivosSeleccionados, ...this.archivosVideo];

      // ✅ LOG: Tamaño total a enviar
      const totalBytes = todosLosArchivos.reduce((sum, f) => sum + f.size, 0);
      console.log(`📊 Análisis final de subida:`);
      console.log(`   Archivos totales: ${todosLosArchivos.length}`);
      console.log(`   Tamaño total: ${(totalBytes / 1024 / 1024).toFixed(2)} MB`);

      // Añadir todos los archivos al FormData
      todosLosArchivos.forEach((file, index) => {
        const relativePath = (file as any).webkitRelativePath || file.name;
        formData.append('archivos', file, relativePath);

        // Actualizar progreso de preparación (0-30%)
        const progreso = Math.round((index / todosLosArchivos.length) * 30);
        this.progresoSubida = progreso;
        this.mensajeProgreso = `Preparando archivos... ${index + 1}/${todosLosArchivos.length}`;
      });

      const uploadUrl = `${this.API_URL}/import-tracking`;
      console.log(`📤 Subiendo a:`, uploadUrl);
      this.mensajeProgreso = 'Iniciando subida...';
      this.progresoSubida = 0;

      // Subir al backend con seguimiento de progreso real y timeout de 30 min
      const resultado = await new Promise<any>((resolve, reject) => {
        this.http.post(uploadUrl, formData, {
          reportProgress: true,
          observe: 'events'
        }).pipe(
          timeout(1800000), // 30 minutos
          catchError(err => {
            if (err.name === 'TimeoutError') {
              console.error('❌ [TIMEOUT] La subida ha superado los 30 minutos');
              return throwError(() => new Error('La subida ha superado el tiempo máximo (30 min). Por favor, intenta con menos archivos o mejor conexión.'));
            }
            return throwError(() => err);
          })
        ).subscribe({
          next: (event: any) => {
            if (event.type === HttpEventType.UploadProgress) {
              // CALCULAR PROGRESO REAL (0-100%)
              const total = event.total || totalBytes;
              this.progresoSubida = Math.round((event.loaded / total) * 100);
              const mbSubidos = (event.loaded / 1024 / 1024).toFixed(2);
              const mbTotal = (total / 1024 / 1024).toFixed(2);
              this.mensajeProgreso = `Subiendo archivos... ${this.progresoSubida}% (${mbSubidos} / ${mbTotal} MB)`;
            } else if (event.type === HttpEventType.Response) {
              console.log('✅ Servidor recibió los archivos. Procesando...');
              this.mensajeProgreso = 'Procesando en servidor...';
              this.progresoSubida = 100;
              resolve(event.body);
            }
          },
          error: (err) => {
            console.error('❌ Error en subida:', err);
            reject(err);
          }
        });
      });

      console.log('✅ Importación completada:', resultado);

      // Mostrar mensaje de éxito
      const resumen = `✅ Importación Completada

📁 Viaje creado: "${this.manifestData.nombre}"
📸 ${this.manifestData.estadisticas.num_fotos} fotos importadas
🎥 ${this.manifestData.estadisticas.num_videos} videos importados
🎤 ${this.manifestData.estadisticas.num_audios} audios importados
🗺️ Track GPS guardado`;

      alert(resumen);

      // 🗑️ NUEVO: Borrar carpeta de Documents después de importar
      try {
        console.log('🗑️ Intentando borrar carpeta de almacenamiento público...');
        // Nota: File System Access API no tiene método delete por seguridad
        // El usuario debe borrar manualmente la carpeta de Documents/AudioPhotoApp/
        console.log('ℹ️ Carpeta no borrada automáticamente (restricción del navegador)');
        console.log('💡 Sugerencia: Borrar manualmente desde el administrador de archivos');
      } catch (error) {
        console.warn('⚠️ No se pudo borrar la carpeta automáticamente:', error);
      }

      // Navegar al viaje importado
      this.router.navigate(['/viajes', resultado.viajeId]);

      // Cerrar modal
      this.mostrarModalImport = false;
      this.importando = false;

    } catch (error: any) {
      console.error('❌ Error en importación:', error);
      console.error('🔗 URL que falló:', `${this.API_URL}/import-tracking`);

      this.importando = false;

      const errorMsg = error.error?.error || error.message || 'Error desconocido';
      alert(`❌ Error al importar:\n\n${errorMsg}\n\nRevisa la consola para más detalles.`);
    }
  }

  // ====================================================================
  // MÉTODOS AUXILIARES
  // ====================================================================

  /**
 * Formatea el tamaño total de archivos
 */
  getTamanoTotal(): string {
    const totalBytes = this.archivosSeleccionados.reduce((sum, f) => sum + f.size, 0);
    const totalMB = (totalBytes / (1024 * 1024)).toFixed(2);
    return `${totalMB} MB`;
  }

  // ====================================================================
  // ✨ NUEVOS MÉTODOS PARA NAVEGACIÓN
  // ====================================================================

  /**
   * Navega a la página de planificación de viajes (con IA)
   */
  irAPlanificarViaje() {
    this.router.navigate(['/planificar-viaje']);
  }

  /**
   * Navega a la lista de viajes futuros
   */
  irAViajesFuturos() {
    this.router.navigate(['/viajes-futuros']);
  }

  /**
   * Navega a la lista de recuerdos (viajes realizados)
   */
  irARecuerdos() {
    this.router.navigate(['/viajes-previstos']);
  }
}
