import { ChangeDetectorRef, Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { environment } from '../../../../environments/environment';

/**
 * Panel aislado con los datos de AudioPhoto de una actividad importada con el puente.
 * Si la actividad no tiene datos (rutas antiguas), no muestra nada y no cambia la vista.
 */
interface DatosAudioPhoto {
  disponible: boolean;
  nombre?: string | null;
  cronica?: any;
  comercios?: any[];
  unificacion?: any;
  salud?: any;
  ficheros?: { fotos: number; audios: number; videos: number };
}

@Component({
  selector: 'app-datos-audiophoto',
  standalone: true,
  imports: [CommonModule],
  template: `
    <section class="dap-card" *ngIf="datos?.disponible">
      <h2>📱 Datos de AudioPhoto</h2>
      <p class="dap-meta">
        {{ datos!.ficheros?.fotos || 0 }} fotos · {{ datos!.ficheros?.audios || 0 }} audios · {{ datos!.ficheros?.videos || 0 }} vídeos
      </p>

      <div class="dap-block" *ngIf="textoCronica">
        <h3>✨ Crónica</h3>
        <p>{{ textoCronica }}</p>
      </div>

      <div class="dap-block" *ngIf="datos!.comercios?.length">
        <h3>🏪 Comercios en la ruta ({{ datos!.comercios!.length }})</h3>
        <ul>
          <li *ngFor="let c of datos!.comercios">{{ nombreComercio(c) }}</li>
        </ul>
      </div>

      <div class="dap-block" *ngIf="datos!.unificacion">
        <h3>🔗 Ruta unificada</h3>
        <p>Esta ruta se unió con datos de otra fuente (reloj o Mi Fitness).</p>
      </div>
    </section>
  `,
  styles: [`
    .dap-card { margin: 12px 16px; padding: 14px; border-radius: 14px; background: var(--ion-card-background, #fff); box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08); }
    .dap-card h2 { margin: 0 0 4px; font-size: 1.05rem; }
    .dap-card h3 { margin: 10px 0 4px; font-size: 0.95rem; }
    .dap-meta { margin: 0; color: #64748b; font-size: 0.85rem; }
    .dap-block p, .dap-block li { font-size: 0.9rem; line-height: 1.4; }
  `]
})
export class DatosAudiophotoComponent implements OnInit {
  datos: DatosAudioPhoto | null = null;

  constructor(private route: ActivatedRoute, private cdr: ChangeDetectorRef) {}

  get textoCronica(): string {
    const c = this.datos?.cronica;
    if (!c) return '';
    if (typeof c === 'string') return c;
    return c.resumenViaje || c.texto || c.cronica || '';
  }

  nombreComercio(c: any): string {
    if (typeof c === 'string') return c;
    return c?.nombre || c?.name || c?.titulo || 'Comercio';
  }

  async ngOnInit(): Promise<void> {
    const id = this.route.snapshot.paramMap.get('actividadId');
    if (!id) return;
    try {
      const r = await fetch(`${environment.apiUrl}/api/travel-bridge/actividades/${id}/extras`);
      if (!r.ok) return;
      const json: DatosAudioPhoto = await r.json();
      if (json.disponible) {
        this.datos = json;
        this.cdr.detectChanges();
      }
    } catch {
      // Sin conexión o sin datos: el panel simplemente no aparece.
    }
  }
}
