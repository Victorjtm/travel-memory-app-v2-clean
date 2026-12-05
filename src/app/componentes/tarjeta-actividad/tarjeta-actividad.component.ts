import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { environment } from '../../../environments/environment';

/**
 * Tarjeta de Inicio: pasos y km a pie del último mes con actividad.
 * Solo lectura; si no hay datos, no ocupa espacio. Lleva a Mi Salud > Estadísticas.
 */
@Component({
  selector: 'app-tarjeta-actividad',
  standalone: true,
  imports: [CommonModule, RouterModule],
  template: `
    <a *ngIf="resumen as r" class="tarjeta-actividad" routerLink="/mi-salud" aria-label="Ver estadísticas de actividad">
      <i class="fa-solid fa-person-walking"></i>
      <span class="texto">
        <strong>Tu actividad · {{ r.etiqueta }}</strong>
        <small>{{ formatoNumero(r.pasos) }} pasos · {{ formatoKm(r.kmAPie) }} a pie · {{ r.rutas }} rutas</small>
      </span>
      <i class="fa-solid fa-chevron-right"></i>
    </a>
  `,
  styles: [`
    .tarjeta-actividad {
      display: flex; align-items: center; gap: 12px;
      margin: 12px 0; padding: 14px 16px; border-radius: 16px;
      background: rgba(13, 148, 136, 0.12); color: inherit; text-decoration: none;
      min-height: 44px;
    }
    .tarjeta-actividad > i:first-child { color: #0d9488; font-size: 20px; }
    .tarjeta-actividad .texto { flex: 1; display: flex; flex-direction: column; }
    .tarjeta-actividad small { opacity: 0.8; }
    .tarjeta-actividad > i:last-child { opacity: 0.6; }
  `],
})
export class TarjetaActividadComponent implements OnInit {
  resumen: { etiqueta: string; pasos: number; kmAPie: number; rutas: number } | null = null;

  async ngOnInit(): Promise<void> {
    try {
      const res = await fetch(`${environment.apiUrl}/api/estadisticas/resumen?granularidad=mes`);
      if (!res.ok) return;
      const j = await res.json();
      if (!j.totales || j.totales.rutas === 0) return;
      this.resumen = {
        etiqueta: this.nombreMes(j.periodo.desde),
        pasos: j.totales.pasos,
        kmAPie: j.totales.kmAPie,
        rutas: j.totales.rutas,
      };
    } catch {
      // Sin conexión: la tarjeta no se muestra.
    }
  }

  formatoNumero(n: number): string {
    return Math.round(n).toLocaleString('es-ES');
  }

  formatoKm(km: number): string {
    return `${km.toFixed(1).replace('.', ',')} km`;
  }

  private nombreMes(fecha: string): string {
    const meses = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    return `${meses[Number(fecha.slice(5, 7)) - 1]} ${fecha.slice(0, 4)}`;
  }
}
