import { Component, Input, Output, EventEmitter } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { Archivo } from '../../../../modelos/archivo';
import { ArchivoThumbnailComponent } from '../../../../componentes/compartidos/archivo-thumbnail/archivo-thumbnail.component';

@Component({
  selector: 'app-archivo-actividad-card',
  standalone: true,
  imports: [CommonModule, RouterModule, ArchivoThumbnailComponent],
  templateUrl: './archivo-actividad-card.component.html',
  styleUrls: ['./archivo-actividad-card.component.scss']
})
export class ArchivoActividadCardComponent {
  @Input() archivo!: Archivo;
  @Input() modoGaleria: boolean = false;
  @Input() fileUrl: string = '';
  @Input() direccionDisplay: string = '';
  
  // IDs para navegación
  @Input() viajePrevistoId!: number;
  @Input() itinerarioId!: number;
  @Input() actividadId!: number;

  @Output() preview = new EventEmitter<Archivo>();
  @Output() delete = new EventEmitter<number>();
  @Output() download = new EventEmitter<number>();
  @Output() searchAudio = new EventEmitter<Archivo>();
  @Output() openAssociated = new EventEmitter<{archivo: Archivo, tipo: 'audio' | 'texto' | 'mapa_ubicacion' | 'gpx' | 'manifest' | 'estadisticas'}>();
  @Output() playAudioPrincipal = new EventEmitter<Archivo>();
  @Output() transcribe = new EventEmitter<Archivo>();
  @Output() toggleSeleccionVideo = new EventEmitter<Archivo>();

  onToggleSeleccionVideo(event?: Event): void {
    if (event) {
      event.stopPropagation();
      event.preventDefault();
    }
    this.toggleSeleccionVideo.emit(this.archivo);
  }

  estaSeleccionadoVideo(): boolean {
    return Number(this.archivo?.seleccionado_video) === 1 || (this.archivo as any)?.seleccionado_video === true;
  }

  esFoto(): boolean {
    const t = (this.archivo?.tipo || '').toLowerCase();
    return t === 'foto' || t === 'imagen';
  }

  onPreview(): void {
    this.preview.emit(this.archivo);
  }

  onDelete(): void {
    this.delete.emit(this.archivo.id);
  }

  onDownload(): void {
    this.download.emit(this.archivo.id);
  }

  onSearchAudio(): void {
    this.searchAudio.emit(this.archivo);
  }

  onOpenAssociated(tipo: 'audio' | 'texto' | 'mapa_ubicacion' | 'gpx' | 'manifest' | 'estadisticas'): void {
    this.openAssociated.emit({archivo: this.archivo, tipo});
  }

  onPlayAudioPrincipal(): void {
    this.playAudioPrincipal.emit(this.archivo);
  }

  onTranscribe(): void {
    this.transcribe.emit(this.archivo);
  }

  esTranscribible(): boolean {
    return this.archivo.tipo === 'audio' || 
           this.archivo.tipo === 'video' || 
           this.tieneArchivoAsociado('audio');
  }

  tieneArchivoAsociado(tipo: 'audio' | 'texto' | 'mapa_ubicacion' | 'gpx' | 'manifest' | 'estadisticas'): boolean {
    return !!this.archivo.archivosAsociados?.some((a) => a.tipo === tipo);
  }

  tieneArchivosAsociados(): boolean {
    return !!this.archivo.archivosAsociados?.length;
  }

  /** Lo que se muestra como titulo: la frase de la foto o, si no tiene, tipo y hora (nunca el nombre del archivo). */
  get tituloLegible(): string {
    const frase = (this.archivo?.descripcion || '').trim();
    if (frase) return frase;
    const nombres: Record<string, string> = { foto: 'Foto', imagen: 'Foto', video: 'Vídeo', audio: 'Nota de voz', texto: 'Texto' };
    const tipo = nombres[this.archivo?.tipo as string] || 'Archivo';
    const hora = this.archivo?.horaCaptura && this.archivo.horaCaptura !== '00:00:00'
      ? this.archivo.horaCaptura.substring(0, 5) : '';
    return hora ? `${tipo} · ${hora}` : tipo;
  }
}
