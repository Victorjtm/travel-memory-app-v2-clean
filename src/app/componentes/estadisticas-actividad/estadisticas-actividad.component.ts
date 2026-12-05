import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { environment } from '../../../environments/environment';

type Granularidad = 'dia' | 'semana' | 'mes' | 'anio';

interface TotalesEstadistica {
  rutas: number;
  diasActivos: number;
  pasos: number;
  kmAPie: number;
  kmTotal: number;
  segAPie: number;
  segTransporte: number;
  porModo: Record<string, { km: number; seg: number }>;
}

interface PuntoSerie {
  desde?: string;
  etiqueta: string;
  pasos?: number;
  kmAPie?: number;
  segTotal?: number;
  horaInicio?: string | null;
  horaFin?: string | null;
}

interface FilaTabla {
  fecha: string;
  nombre?: string;
  rutas?: number;
  horaInicio: string | null;
  horaFin: string | null;
  pasos: number;
  kmAPie: number;
  kmTotal: number;
  segTotal: number;
}

interface RespuestaEstadistica {
  granularidad: Granularidad;
  periodo: { desde: string; hasta: string; etiqueta: string };
  desdeFecha: string;
  ultimoConDatos: string;
  totales: TotalesEstadistica;
  serie: PuntoSerie[];
  dias: FilaTabla[];
  rutasDetalle: FilaTabla[];
  avisos: { tipo: string; fecha: string }[];
  nota: string;
}

const NOMBRE_MODO: Record<string, string> = {
  walking: 'A pie',
  running: 'Corriendo',
  cycling: 'Bici',
  driving: 'Coche o taxi',
  bus: 'Bus',
  train: 'Tren',
  boat: 'Barco',
  plane: 'Avión',
  other: 'Otro vehículo',
  unknown: 'Sin identificar',
};

const ICONO_MODO: Record<string, string> = {
  walking: '🚶', running: '🏃', cycling: '🚲', driving: '🚗', bus: '🚌',
  train: '🚆', boat: '⛴️', plane: '✈️', other: '🚙', unknown: '❔',
};

/**
 * Estadísticas de actividad (pasos, km a pie, tiempos) por día, semana, mes o año.
 * Solo lectura. Datos desde 01-09-2026 (los anteriores no se incluyen).
 */
@Component({
  selector: 'app-estadisticas-actividad',
  standalone: true,
  imports: [CommonModule],
  template: `
    <section class="est-card">
      <div class="est-periodos" role="group" aria-label="Periodo">
        <button *ngFor="let g of granularidades" [class.activo]="granularidad === g.valor"
                (click)="cambiarGranularidad(g.valor)">{{ g.nombre }}</button>
      </div>

      <div class="est-navegacion" *ngIf="respuesta">
        <button (click)="mover(-1)" aria-label="Periodo anterior">‹</button>
        <span class="est-etiqueta">{{ etiquetaPeriodo() }}</span>
        <button (click)="mover(1)" aria-label="Periodo siguiente">›</button>
      </div>
      <button class="est-ultimo" *ngIf="respuesta && respuesta.ultimoConDatos !== respuesta.periodo.desde"
              (click)="irAUltimo()">Ir al último día con actividad ({{ respuesta.ultimoConDatos }})</button>

      <p class="est-estado" *ngIf="cargando">Calculando…</p>
      <p class="est-error" *ngIf="error">{{ error }}</p>

      <ng-container *ngIf="respuesta && !cargando">
        <div class="est-kpis">
          <div class="est-kpi principal">
            <span class="valor">{{ formatoNumero(respuesta.totales.pasos) }}</span>
            <span class="etiqueta">pasos a pie</span>
          </div>
          <div class="est-kpi">
            <span class="valor">{{ formatoKm(respuesta.totales.kmAPie) }}</span>
            <span class="etiqueta">km a pie</span>
          </div>
          <div class="est-kpi">
            <span class="valor">{{ formatoTiempo(respuesta.totales.segAPie) }}</span>
            <span class="etiqueta">andando</span>
          </div>
          <div class="est-kpi">
            <span class="valor">{{ formatoTiempo(respuesta.totales.segTransporte) }}</span>
            <span class="etiqueta">en transporte</span>
          </div>
          <div class="est-kpi">
            <span class="valor">{{ respuesta.totales.rutas }}</span>
            <span class="etiqueta">rutas · {{ respuesta.totales.diasActivos }} días</span>
          </div>
        </div>

        <p class="est-vacio" *ngIf="respuesta.totales.rutas === 0">Sin rutas en este periodo.</p>

        <div class="est-modos" *ngIf="modos().length">
          <h4>Por medio de transporte</h4>
          <div class="est-modo" *ngFor="let m of modos()">
            <span class="icono">{{ icono(m.clave) }}</span>
            <span class="nombre">{{ nombreModo(m.clave) }}</span>
            <span class="km">{{ formatoKm(m.km) }}</span>
            <span class="tiempo">{{ formatoTiempo(m.seg) }}</span>
          </div>
        </div>

        <div class="est-serie" *ngIf="respuesta.granularidad !== 'dia' && respuesta.serie.length">
          <h4>{{ tituloSerie() }}</h4>
          <div class="est-barras">
            <div class="est-barra" *ngFor="let p of respuesta.serie"
                 [title]="p.etiqueta + ': ' + formatoNumero(p.pasos || 0) + ' pasos'">
              <div class="relleno" [style.height.%]="alturaBarra(p.pasos || 0)"></div>
              <span class="rotulo">{{ rotuloBarra(p) }}</span>
            </div>
          </div>
        </div>

        <div class="est-rutas" *ngIf="respuesta.granularidad === 'dia' && respuesta.serie.length">
          <h4>Rutas del día</h4>
          <div class="est-ruta" *ngFor="let r of respuesta.serie">
            <strong>{{ r.etiqueta }}</strong>
            <span>{{ horas(r) }}</span>
            <span>{{ formatoNumero(r.pasos || 0) }} pasos · {{ formatoKm(r.kmAPie || 0) }} a pie · {{ formatoTiempo(r.segTotal || 0) }}</span>
          </div>
        </div>

        <div class="est-tabla" *ngIf="filasTabla().length">
          <h4>{{ granularidad === 'dia' ? 'Detalle por ruta' : 'Detalle por día' }}</h4>
          <div class="est-tabla-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">{{ granularidad === 'dia' ? 'Ruta' : 'Día' }}</th>
                  <th scope="col">Horario</th>
                  <th scope="col" class="num">Km a pie</th>
                  <th scope="col" class="num">Km total</th>
                  <th scope="col" class="num">Tiempo</th>
                  <th scope="col" class="num">Pasos</th>
                </tr>
              </thead>
              <tbody>
                <tr *ngFor="let f of filasTabla()">
                  <th scope="row">
                    {{ granularidad === 'dia' ? f.nombre : fechaFila(f.fecha) }}
                    <small *ngIf="granularidad !== 'dia' && (f.rutas || 0) > 1">{{ f.rutas }} rutas</small>
                  </th>
                  <td>{{ horario(f) }}</td>
                  <td class="num">{{ formatoKm(f.kmAPie) }}</td>
                  <td class="num">{{ formatoKm(f.kmTotal) }}</td>
                  <td class="num">{{ formatoTiempo(f.segTotal) }}</td>
                  <td class="num">{{ formatoNumero(f.pasos) }}</td>
                </tr>
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Total{{ granularidad !== 'dia' ? ' · ' + respuesta.totales.diasActivos + ' días' : '' }}</th>
                  <td>{{ horarioTotal() }}</td>
                  <td class="num">{{ formatoKm(respuesta.totales.kmAPie) }}</td>
                  <td class="num">{{ formatoKm(respuesta.totales.kmTotal) }}</td>
                  <td class="num">{{ formatoTiempo(respuesta.totales.segAPie + respuesta.totales.segTransporte) }}</td>
                  <td class="num">{{ formatoNumero(respuesta.totales.pasos) }}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>

        <details class="est-avisos" *ngIf="respuesta.avisos.length">
          <summary>{{ respuesta.avisos.length }} registros revisados</summary>
          <p>Se han corregido o excluido algunos registros para que los datos sean coherentes
             (sin tiempo, distancias que no cuadran o posibles duplicados).</p>
        </details>

        <p class="est-nota">{{ respuesta.nota }}</p>
      </ng-container>
    </section>
  `,
  styles: [`
    /* Colores explícitos: la página hereda texto claro, así que la tarjeta define el suyo. */
    .est-card {
      --est-fondo: #ffffff; --est-texto: #0f172a; --est-secundario: #475569;
      --est-borde: #cbd5e1; --est-suave: #e2e8f0; --est-acento: #0f766e; --est-barra: #0d9488;
      background: var(--est-fondo); color: var(--est-texto);
      border-radius: 16px; padding: 16px; box-sizing: border-box;
    }
    @media (prefers-color-scheme: dark) {
      .est-card {
        --est-fondo: #0f172a; --est-texto: #f8fafc; --est-secundario: #cbd5e1;
        --est-borde: #475569; --est-suave: #1e293b; --est-acento: #5eead4; --est-barra: #2dd4bf;
      }
    }
    .est-periodos { display: flex; gap: 8px; margin-bottom: 12px; }
    .est-periodos button {
      flex: 1; min-height: 40px; border-radius: 999px; font-weight: 600;
      border: 1px solid var(--est-borde); background: var(--est-fondo); color: var(--est-texto);
    }
    .est-periodos button.activo { background: var(--est-barra); color: #ffffff; border-color: var(--est-barra); }
    .est-navegacion { display: flex; align-items: center; justify-content: space-between; margin: 8px 0; }
    .est-navegacion button {
      min-width: 44px; min-height: 44px; font-size: 22px; border: none;
      background: transparent; color: var(--est-texto);
    }
    .est-etiqueta { font-weight: 700; font-size: 17px; color: var(--est-texto); }
    .est-ultimo {
      width: 100%; min-height: 40px; margin-bottom: 8px; border-radius: 10px;
      border: 1px dashed var(--est-acento); background: transparent; color: var(--est-acento); font-weight: 600;
    }
    .est-kpis { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin: 12px 0; }
    .est-kpi {
      background: var(--est-suave); border-radius: 14px; padding: 10px;
      display: flex; flex-direction: column; color: var(--est-texto);
    }
    .est-kpi.principal { grid-column: span 2; }
    .est-kpi .valor { font-size: 24px; font-weight: 800; color: var(--est-texto); }
    .est-kpi.principal .valor { font-size: 34px; }
    .est-kpi .etiqueta { font-size: 13px; color: var(--est-secundario); }
    .est-modos h4, .est-serie h4, .est-rutas h4 { margin: 14px 0 6px; font-size: 15px; color: var(--est-texto); }
    .est-modo {
      display: grid; grid-template-columns: 28px 1fr auto auto; gap: 8px; align-items: center;
      padding: 6px 0; border-bottom: 1px solid var(--est-suave); color: var(--est-texto);
    }
    .est-modo .km { font-weight: 700; }
    .est-modo .tiempo { color: var(--est-secundario); font-size: 13px; }
    .est-barras { display: flex; align-items: flex-end; gap: 4px; height: 140px; }
    .est-barra { flex: 1; display: flex; flex-direction: column; justify-content: flex-end; height: 100%; }
    .est-barra .relleno { background: var(--est-barra); border-radius: 4px 4px 0 0; min-height: 2px; }
    .est-barra .rotulo { font-size: 10px; text-align: center; color: var(--est-secundario); margin-top: 4px; }
    .est-ruta {
      display: grid; gap: 2px; padding: 8px 0; border-bottom: 1px solid var(--est-suave); color: var(--est-texto);
    }
    .est-ruta span { color: var(--est-secundario); font-size: 13px; }
    .est-nota, .est-avisos p { font-size: 12px; color: var(--est-secundario); }
    .est-avisos summary { color: var(--est-texto); cursor: pointer; }
    .est-estado { color: var(--est-secundario); }
    .est-error { color: #b91c1c; font-weight: 600; }
    @media (prefers-color-scheme: dark) { .est-error { color: #fca5a5; } }
    .est-tabla h4 { margin: 14px 0 6px; font-size: 15px; color: var(--est-texto); }
    .est-tabla-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
    .est-tabla table { width: 100%; border-collapse: collapse; font-size: 14px; color: var(--est-texto); }
    .est-tabla th, .est-tabla td {
      padding: 8px 10px; text-align: left; white-space: nowrap;
      border-bottom: 1px solid var(--est-suave); color: var(--est-texto);
    }
    .est-tabla thead th { font-size: 12px; font-weight: 700; color: var(--est-secundario); border-bottom: 2px solid var(--est-borde); }
    .est-tabla tbody th { font-weight: 600; }
    .est-tabla tbody th small { display: block; font-weight: 400; font-size: 12px; color: var(--est-secundario); }
    .est-tabla td { color: var(--est-secundario); }
    .est-tabla .num { text-align: right; font-variant-numeric: tabular-nums; }
    .est-tabla tbody td.num:last-child { color: var(--est-texto); font-weight: 600; }
    .est-tabla tfoot th, .est-tabla tfoot td {
      font-weight: 800; color: var(--est-texto); background: var(--est-suave); border-bottom: none;
    }
    .est-vacio { color: var(--est-secundario); text-align: center; padding: 16px 0; }
  `],
})
export class EstadisticasActividadComponent implements OnInit {
  readonly granularidades: { valor: Granularidad; nombre: string }[] = [
    { valor: 'dia', nombre: 'Día' },
    { valor: 'semana', nombre: 'Semana' },
    { valor: 'mes', nombre: 'Mes' },
    { valor: 'anio', nombre: 'Año' },
  ];
  granularidad: Granularidad = 'mes';
  fechaAncla: string | null = null;
  respuesta: RespuestaEstadistica | null = null;
  cargando = false;
  error = '';

  ngOnInit(): void {
    this.cargar();
  }

  cambiarGranularidad(g: Granularidad): void {
    this.granularidad = g;
    this.fechaAncla = null;
    this.cargar();
  }

  irAUltimo(): void {
    this.fechaAncla = this.respuesta?.ultimoConDatos ?? null;
    this.cargar();
  }

  /** Avanza o retrocede un periodo completo desde el periodo actual. */
  mover(dir: -1 | 1): void {
    if (!this.respuesta) return;
    const base = new Date(`${this.respuesta.periodo.desde}T12:00:00Z`);
    switch (this.granularidad) {
      case 'dia': base.setUTCDate(base.getUTCDate() + dir); break;
      case 'semana': base.setUTCDate(base.getUTCDate() + 7 * dir); break;
      case 'mes': base.setUTCMonth(base.getUTCMonth() + dir, 1); break;
      case 'anio': base.setUTCFullYear(base.getUTCFullYear() + dir); break;
    }
    this.fechaAncla = base.toISOString().slice(0, 10);
    this.cargar();
  }

  async cargar(): Promise<void> {
    this.cargando = true;
    this.error = '';
    try {
      const q = new URLSearchParams({ granularidad: this.granularidad });
      if (this.fechaAncla) q.set('fecha', this.fechaAncla);
      const res = await fetch(`${environment.apiUrl}/api/estadisticas/resumen?${q.toString()}`);
      const json = await res.json();
      if (!res.ok || json.error) throw new Error(json.error || `Error ${res.status}`);
      this.respuesta = json as RespuestaEstadistica;
    } catch (e: any) {
      this.error = 'No se pudieron cargar las estadísticas. ' + (e?.message || '');
    } finally {
      this.cargando = false;
    }
  }

  etiquetaPeriodo(): string {
    const p = this.respuesta!.periodo;
    if (this.granularidad === 'dia') return this.fechaLarga(p.desde);
    if (this.granularidad === 'semana') return `${this.fechaCorta(p.desde)} – ${this.fechaCorta(p.hasta)}`;
    if (this.granularidad === 'mes') return this.nombreMes(p.desde) + ' ' + p.desde.slice(0, 4);
    return p.desde.slice(0, 4);
  }

  tituloSerie(): string {
    return this.granularidad === 'anio' ? 'Pasos por mes' : 'Pasos por día';
  }

  alturaBarra(valor: number): number {
    const max = Math.max(1, ...this.respuesta!.serie.map(p => p.pasos || 0));
    return Math.max(2, (valor / max) * 100);
  }

  rotuloBarra(p: PuntoSerie): string {
    if (this.granularidad === 'anio') return this.nombreMes(p.desde!).slice(0, 3);
    return p.desde ? p.desde.slice(8, 10) : '';
  }

  modos(): { clave: string; km: number; seg: number }[] {
    const porModo = this.respuesta?.totales.porModo ?? {};
    return Object.entries(porModo)
      .filter(([, v]) => v.km > 0 || v.seg > 0)
      .map(([clave, v]) => ({ clave, km: v.km, seg: v.seg }))
      .sort((a, b) => b.km - a.km);
  }

  icono(clave: string): string { return ICONO_MODO[clave] ?? '❔'; }
  nombreModo(clave: string): string { return NOMBRE_MODO[clave] ?? 'Otro'; }

  /** Filas de la tabla: rutas en la vista Día, días con actividad en el resto. */
  filasTabla(): FilaTabla[] {
    if (!this.respuesta) return [];
    return (this.granularidad === 'dia' ? this.respuesta.rutasDetalle : this.respuesta.dias) ?? [];
  }

  horario(f: FilaTabla): string {
    if (!f.horaInicio) return '—';
    return f.horaFin ? `${f.horaInicio} – ${f.horaFin}` : `desde ${f.horaInicio}`;
  }

  /** Horario del total solo tiene sentido en un día. */
  horarioTotal(): string {
    if (this.granularidad !== 'dia') return '';
    const filas = this.filasTabla();
    const ini = filas.map(f => f.horaInicio).filter(Boolean).sort()[0];
    const fin = filas.map(f => f.horaFin).filter(Boolean).sort().pop();
    return ini ? `${ini} – ${fin ?? ''}` : '';
  }

  fechaFila(fecha: string): string {
    const dias = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
    const d = new Date(`${fecha}T12:00:00Z`).getUTCDay();
    return `${dias[d]} ${this.fechaCorta(fecha)}`;
  }

  horas(r: PuntoSerie): string {
    if (!r.horaInicio) return '';
    return r.horaFin ? `${r.horaInicio} – ${r.horaFin}` : `desde las ${r.horaInicio}`;
  }

  formatoNumero(n: number): string {
    // es-ES no separa los miles en números de 4 cifras: se hace a mano para que la columna sea uniforme.
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  formatoKm(km: number): string {
    if (!km) return '0 km';
    return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1).replace('.', ',')} km`;
  }

  formatoTiempo(seg: number): string {
    const h = Math.floor(seg / 3600), m = Math.floor((seg % 3600) / 60);
    if (!h && !m) return '0 min';
    if (!h) return `${m} min`;
    return m ? `${h} h ${m} min` : `${h} h`;
  }

  private nombreMes(fecha: string): string {
    const meses = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    return meses[Number(fecha.slice(5, 7)) - 1];
  }

  private fechaLarga(fecha: string): string {
    return `${Number(fecha.slice(8, 10))} de ${this.nombreMes(fecha)} de ${fecha.slice(0, 4)}`;
  }

  private fechaCorta(fecha: string): string {
    return `${Number(fecha.slice(8, 10))} ${this.nombreMes(fecha).slice(0, 3)}`;
  }
}
