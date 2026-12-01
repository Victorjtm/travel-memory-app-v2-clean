import { ChangeDetectorRef, Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { environment } from '../../../../environments/environment';

/**
 * Panel aislado con los datos de AudioPhoto de una actividad importada con el puente.
 * Si la actividad no tiene datos (rutas antiguas), no muestra nada y no cambia la vista.
 */
@Component({
  selector: 'app-datos-audiophoto',
  standalone: true,
  imports: [CommonModule],
  template: `
    <section class="dap-card" *ngIf="datos?.disponible">
      <h2>📱 Datos de AudioPhoto</h2>
      <p class="dap-meta">
        {{ datos.ficheros?.fotos || 0 }} fotos · {{ datos.ficheros?.audios || 0 }} audios · {{ datos.ficheros?.videos || 0 }} vídeos
      </p>

      <details *ngIf="datos.cronica as c" open>
        <summary>✨ Crónica{{ c.tituloEpico ? ': ' + c.tituloEpico : '' }}</summary>
        <p *ngIf="c.resumenViaje">{{ c.resumenViaje }}</p>
        <p *ngIf="c.resumenClima">🌤️ {{ c.resumenClima }}</p>
        <ul *ngIf="lista(c.cronicaFotos).length">
          <li *ngFor="let f of c.cronicaFotos"><strong *ngIf="f.lugarDestacado">{{ f.lugarDestacado }}: </strong>{{ f.pieNarrativo || textoLibre(f) }}</li>
        </ul>
        <p *ngIf="c.dictadoOriginal"><em>Dictado: {{ c.dictadoOriginal }}</em></p>
      </details>

      <details *ngIf="lista(datos.comercios).length">
        <summary>🏪 Comercios en la ruta ({{ datos.comercios.length }})</summary>
        <ul>
          <li *ngFor="let c of datos.comercios">
            <strong>{{ c.nombre || 'Comercio' }}</strong>
            <span *ngIf="c.categoria"> · {{ c.categoria }}</span>
            <span *ngIf="c.oferta"> · {{ c.oferta }}</span>
            <a *ngIf="enlaceMapa(c) as mapa" [href]="mapa" target="_blank" rel="noopener"> · Ver en el mapa</a>
          </li>
        </ul>
      </details>

      <details *ngIf="datos.estadisticas as e">
        <summary>⏱️ Tiempos, altitud y ritmo</summary>
        <ul>
          <li *ngIf="e.enMarcha">En marcha: {{ e.enMarcha }}</li>
          <li *ngIf="e.parado">Parado: {{ e.parado }}</li>
          <li *ngIf="e.total">Tiempo total (con pausas): {{ e.total }}</li>
          <li *ngIf="e.altitudMax !== null">Altitud máxima: {{ e.altitudMax }} m<span *ngIf="e.altitudMin !== null"> · mínima: {{ e.altitudMin }} m</span></li>
          <li *ngIf="e.cadencia">Cadencia: {{ e.cadencia }} pasos/min</li>
          <li *ngIf="e.zancada">Zancada: {{ e.zancada }} cm</li>
        </ul>
        <ng-container *ngIf="lista(e.pausas).length">
          <h3>Pausas</h3>
          <ul><li *ngFor="let p of e.pausas">{{ p.mensaje || textoLibre(p) }}</li></ul>
        </ng-container>
        <ng-container *ngIf="lista(e.sesiones).length">
          <h3>Sesiones</h3>
          <ul>
            <li *ngFor="let s of e.sesiones">
              {{ s.nombre }} ({{ s.horaInicio }}–{{ s.horaFin }}): {{ s.distanciaKm }} km · {{ s.duracionTexto }} · {{ s.pasos }} pasos · {{ s.calorias }} kcal
            </li>
          </ul>
        </ng-container>
      </details>

      <details *ngIf="datos.salud?.totales">
        <summary>❤️ Salud del reloj</summary>
        <ul>
          <li>Distancia: {{ datos.salud.totales.distanciaKm }} km · Pasos: {{ datos.salud.totales.pasos }}</li>
          <li>Calorías: {{ datos.salud.totales.caloriasActivas }} activas · {{ datos.salud.caloriasTotales || '—' }} totales</li>
          <li *ngIf="datos.salud.totales.fcMax">Pulso: {{ datos.salud.totales.fcMedia || '—' }} medio · {{ datos.salud.totales.fcMax }} máximo</li>
          <li *ngIf="datos.salud.ritmoMedio">Ritmo medio: {{ datos.salud.ritmoMedio }}</li>
          <li *ngIf="datos.salud.duracionFormateada">Duración: {{ datos.salud.duracionFormateada }}</li>
        </ul>
        <div *ngFor="let i of lista(datos.salud.intervalos); let n = index">
          <h3>Tramo {{ n + 1 }}: {{ i.inicio | date:'dd/MM HH:mm' }} – {{ i.fin | date:'HH:mm' }}</h3>
          <p>{{ i.distanciaKm }} km · {{ i.pasos }} pasos · {{ i.calorias }} kcal</p>
          <p *ngIf="lista(i.splits).length">
            <span class="dap-split" *ngFor="let s of i.splits">km {{ s.km }}: {{ s.pace }}</span>
          </p>
        </div>
        <ng-container *ngIf="zonas().length">
          <h3>Zonas de pulso</h3>
          <ul><li *ngFor="let z of zonas()">{{ z }}</li></ul>
        </ng-container>
      </details>

      <details *ngIf="conLugar().length">
        <summary>📍 Dónde se hizo cada recuerdo ({{ conLugar().length }})</summary>
        <ul>
          <li *ngFor="let r of conLugar()">
            <a [href]="url(r.url)" target="_blank" rel="noopener">{{ r.nombre }}</a>
            <span *ngIf="r.direccion"> · {{ r.direccion }}</span>
            <span *ngIf="r.origen === 'acompanante'"> · de un acompañante</span>
          </li>
        </ul>
      </details>

      <details *ngIf="datos.unificacion">
        <summary>🔗 Ruta unificada</summary>
        <ul><li *ngFor="let c of lista(datos.unificacion.carpetas)">{{ textoLibre(c) }}</li></ul>
        <p *ngFor="let a of lista(datos.unificacion.avisos)">⚠️ {{ textoLibre(a) }}</p>
      </details>

      <details *ngIf="lista(datos.otrosFicheros).length">
        <summary>🗂️ Otros ficheros de la ruta ({{ datos.otrosFicheros.length }})</summary>
        <ul>
          <li *ngFor="let f of datos.otrosFicheros">
            <a [href]="url(f.url)" target="_blank" rel="noopener">{{ f.ruta }}</a> ({{ tamano(f.bytes) }})
          </li>
        </ul>
      </details>
    </section>
  `,
  styles: [`
    .dap-card { margin: 12px 16px; padding: 14px; border-radius: 14px; background: var(--ion-card-background, #fff); color: #1e293b; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08); overflow-wrap: anywhere; }
    .dap-card h2 { margin: 0 0 4px; font-size: 1.05rem; }
    .dap-card h3 { margin: 10px 0 4px; font-size: 0.9rem; }
    .dap-meta { margin: 0; color: #64748b; font-size: 0.85rem; }
    details { margin-top: 10px; }
    summary { cursor: pointer; font-weight: 600; font-size: 0.95rem; }
    p, li { font-size: 0.9rem; line-height: 1.4; }
    .dap-split { display: inline-block; margin: 0 10px 4px 0; }
  `]
})
export class DatosAudiophotoComponent implements OnInit {
  datos: any = null;

  constructor(private route: ActivatedRoute, private cdr: ChangeDetectorRef) {}

  lista(v: any): any[] {
    return Array.isArray(v) ? v : [];
  }

  /** Muestra un dato de forma legible aunque cambie su estructura. */
  textoLibre(v: any): string {
    if (v === null || v === undefined) return '';
    if (typeof v !== 'object') return String(v);
    return Object.entries(v)
      .filter(([, valor]) => valor !== null && valor !== '' && typeof valor !== 'object')
      .map(([clave, valor]) => `${clave}: ${valor}`)
      .join(' · ');
  }

  zonas(): string[] {
    const z = this.datos?.salud?.heart_rate?.zones || {};
    return Object.entries(z)
      .filter(([, v]) => v && v !== '00:00:00')
      .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`);
  }

  conLugar(): any[] {
    return this.lista(this.datos?.recuerdos).filter(r => r.url && (r.direccion || r.origen));
  }

  enlaceMapa(c: any): string | null {
    if (/^https:\/\//.test(c?.googleMapsUrl || '')) return c.googleMapsUrl;
    return c?.lat && c?.lng ? `https://www.google.com/maps/search/?api=1&query=${c.lat},${c.lng}` : null;
  }

  url(relativa: string): string {
    return `${environment.apiUrl}${relativa}`;
  }

  tamano(bytes: number): string {
    return bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  async ngOnInit(): Promise<void> {
    const id = this.route.snapshot.paramMap.get('actividadId');
    if (!id) return;
    try {
      const r = await fetch(`${environment.apiUrl}/api/travel-bridge/actividades/${id}/extras`);
      if (!r.ok) return;
      const json = await r.json();
      if (json.disponible) {
        this.datos = json;
        this.cdr.detectChanges();
      }
    } catch {
      // Sin conexión o sin datos: el panel simplemente no aparece.
    }
  }
}
