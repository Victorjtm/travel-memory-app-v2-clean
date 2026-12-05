# CLAUDE.md - Travel Memory

## 1. Propósito
Aplicación web (Angular 19 + Angular Material) con backend Node/Express y SQLite para planificar viajes y revivir los ya hechos: itinerarios, actividades, fotos/vídeos/audios, rutas GPX, álbum tipo libro, generación de vídeo y salud. Se alimenta de las exportaciones de **AudioPhoto** (`C:\proyectos\audio-photo-app`).

Hoy se usa sobre todo en PC (corre solo en local). En el futuro se usará desde el móvil contra un servidor y por más personas: **toda pantalla debe verse igual de bien en móvil y en PC**.

## 2. Arranque
- `npm start`: backend (`src/app/server.js`, con `node --watch` sobre `server.js` y `backend-services`) y frontend (`ng serve`, puerto 4200).
- Comprobación rápida: `npx ng build --configuration development`.

## 3. Mapa
- `src/app/server.js`: API Express + SQLite.
- `src/app/backend-services/generador-pelicula-ffmpeg.service.js`: vídeo MP4 del viaje (lo genera el servidor).
- `src/app/paginas/viajes-previstos/`: Mis viajes, itinerarios, actividades y archivos.
  - `archivos-actividades-itinerario.component.*`: galería y visor (zoom, giro, mejora, guardar copia / reemplazar).
  - `itinerario/album-libro/`: álbum (portada, hoja de ajustes, paso de páginas, pantalla completa). Componente muy grande.
- `src/app/componentes/`: `cabecera` (menú; barra inferior en móvil), `mini-mapa-gpx` (mapa en imagen), `reproductor-animado-gpx`, `estadisticas-actividad` y `tarjeta-actividad`.
- `src/app/backend-services/estadisticas/`: cálculo y API de estadísticas de actividad (solo lectura).
- `src/app/servicios/`: `video-generator.service.ts` (arma la secuencia), `route-video-generator.service.ts` (vídeo de cada tramo).

## 4. Criterios de usabilidad acordados
- Lenguaje cotidiano; nada de nombres de archivo ni textos técnicos en pantalla ni en vídeo.
- Datos de cada recuerdo: descripción (si hay), hora, km del recorrido, tiempo desde la salida, barra de progreso e hitos (Salida, Mitad del camino, Último recuerdo). La fecha solo al principio o al cambiar de día.
- Nombres de secciones: **Mis planes** (futuros) y **Mis viajes** (realizados).
- Ver `ESTUDIO_USABILIDAD.md` para el plan por fases.

## 5. Trampas conocidas
- Una animación de entrada con `fill-mode: both` deja `transform` y rompe los modales `position: fixed`: usar `backwards`.
- `zoompan` de FFmpeg tiembla: ampliar la imagen antes (ver `filtroZoomSuave`) y superponer el texto después.
- Algunos `.scss` mezclan finales de línea CRLF/LF y su diff sale ruidoso.
- `album-inmersivo` (clase en `body`) oculta el menú inferior en móvil mientras el álbum está abierto.

## 6. Estado

### v1.1.0
- Estadísticas de actividad (solo lectura, desde el 01-09-2026): `GET /api/estadisticas/resumen?granularidad=dia|semana|mes|anio&fecha=AAAA-MM-DD` (`backend-services/estadisticas/`), pestaña **Estadísticas** en Mi Salud (`componentes/estadisticas-actividad`) y tarjeta "Tu actividad" en Inicio (`componentes/tarjeta-actividad`, no ocupa espacio sin datos). Pasos del reloj (`travel_health_activity`) con prioridad sobre los estimados; km a pie y en transporte por modo.
- Archivos: recorte de fotos en el visor (proporción libre o fija, asas, gira y voltea con la foto; se guarda como copia o reemplazo).

### v1.0.0
- Navegación móvil, nombres y textos claros; retirada la pantalla antigua `/recuerdos`.
- Botón "Ver Itinerarios" en las tarjetas de viaje.
- Archivos: galería por defecto, herramientas plegables, visor con zoom/giro/mejora; guardar copia, reemplazar y volver a la original (`/archivos/:id/reemplazar-imagen`, `/restaurar-original`).
- Álbum: portada con "Abrir el álbum" y hoja "Cómo quieres ver tu álbum"; paso de página más fluido, deslizamiento y sonido; pausa/play también para vídeos y animaciones.
- Álbum en pantalla completa y pantalla final ajustadas a portátil.
- Mapa en modo imagen con callejero y recorrido completo; botones para guardar animaciones como vídeo.
- Datos útiles por recuerdo en álbum, vídeo y Archivos; zoom de fotos en vídeo sin temblor.

### Pendiente
- Dos distancias distintas para el mismo viaje (6,61 km en tarjetas y título; 9,02 km en álbum y vídeo).
- El vídeo de cierre trae "FIN" con símbolos que salen como cuadros, y el de intro un libro con texto ajeno al viaje (son archivos de vídeo).
- Avisos `alert`/`confirm` del navegador, asistente de importación y asistente IA (fases 2 y 3 del estudio).
- Mejora de fotos con IA: sin decidir.
