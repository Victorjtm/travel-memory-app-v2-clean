# Estudio de usabilidad – Travel Memory

Revisión hecha leyendo las pantallas y flujos de la app: Inicio, Planificar con IA, Viajes futuros, Recuerdos (viajes), Itinerarios, Actividades, Archivos, Álbum libro, Mi Salud y Ajustes. Está escrito desde el punto de vista de quien usa la app, no del código.

> Nota: es una revisión del código de las pantallas, no una prueba con la app en marcha. Antes de cambiar nada conviene que me digas qué puntos coinciden con lo que notas al usarla.

---

## 1. Lo que ya funciona bien (conviene mantenerlo)

- **Aspecto limpio y coherente**: colores suaves, tarjetas con foto grande al estilo Airbnb, botones redondeados. Da sensación de app cuidada.
- **Tarjetas con foto** en viajes, itinerarios y actividades: se reconoce un viaje de un vistazo. Si no hay foto, sale un dibujo de relleno en lugar de un hueco vacío.
- **Vista Cuadrícula / Lista** en casi todas las pantallas.
- **Pantallas vacías con explicación** ("Aún no tienes viajes planificados…") y botón para empezar.
- **Estados de carga y de error** con botón "Reintentar" en Viajes futuros.
- **Asistente de IA con ejemplo** ("Quiero ir a Barcelona 3 días…"): ayuda a no quedarse en blanco.
- **Confirmación antes de borrar un viaje**, explicando qué se pierde.

---

## 2. Problemas principales (ordenados por importancia para el usuario)

### A. Los nombres de las secciones confunden
Hoy el usuario se encuentra con palabras que parecen lo mismo pero no lo son:

| Dónde aparece | Qué ve el usuario | Qué es en realidad |
|---|---|---|
| Menú superior "**Recuerdos**" | te lleva a la lista de viajes | la biblioteca de viajes ya realizados |
| Una página que se llama "**Mis recuerdos**" | una lista de ejemplos casi vacía | una pantalla antigua, sin utilidad real |
| Inicio, "Recuerdos" | "Explora viajes importados…" | la misma biblioteca |
| Menú "**Futuros**" | viajes planificados | viajes con IA aún no realizados |

**Consecuencia**: el usuario no sabe si "Recuerdos", "Mis recuerdos" y "Mi memoria de viajes" son lugares distintos. Además la pantalla antigua "Mis recuerdos" puede aparecer y no sirve para nada.

**Propuesta**: usar un solo nombre por cosa ("Mis viajes" para lo realizado, "Planes" para lo futuro) y retirar la pantalla antigua.

### B. Demasiados botones solo con un icono
En las cabeceras de Recuerdos, Itinerarios, Actividades y Archivos hay filas de círculos con iconos (+, enlace, deslizadores, mapa, libro, escoba…). Sin texto, el usuario tiene que adivinar qué hace cada uno; en el móvil no existe el "pasar el ratón" para ver la ayuda.

- El icono del **enlace** (unificar destinos) y la **escoba** (unificar duplicados) no se entienden sin explicación.
- El icono de los **deslizadores** esconde cosas muy distintas (ver por fechas, ver mapa).

**Propuesta**: poner texto corto junto al icono en las acciones importantes ("+ Importar ruta", "Mapa", "Álbum") y dejar solo icono en las secundarias.

### C. Las opciones de cada tarjeta están escondidas
Para ver "Álbum, Mapa, Itinerarios, Actualizar, Eliminar" hay que **tocar la tarjeta**, y solo se avisa con un pequeño "…" en la foto. Mucha gente tocará la tarjeta esperando entrar al viaje y se encontrará con un panel de botones, o no descubrirá que existe.

**Propuesta**: que tocar la tarjeta **abra el viaje** (lo más esperado) y que las acciones salgan de un botón "⋯" visible y claro. Las más usadas (Álbum, Mapa) pueden verse siempre.

### D. Avisos del navegador (ventanas "alert") por todas partes
Hay unas **270 ventanas emergentes** del sistema para avisar de cosas como "Viaje eliminado correctamente", "Error al guardar", "Coordenada copiada". Son ventanas grises que bloquean la pantalla, que no encajan con el diseño y que obligan a pulsar "Aceptar" aunque solo sea informativo. Las más cargadas son archivos de actividad (45), borrado de archivos sin asignar (34), el álbum (25) y el editor de rutas (22).

**Propuesta**: sustituirlas por avisos pequeños que aparecen unos segundos y desaparecen solos (tipo "toast"), y dejar las ventanas solo para confirmar cosas serias como borrar. Los textos de error deberían decir qué hacer, no mostrar mensajes técnicos.

### E. Las confirmaciones de borrado son ventanas del navegador
Aunque sí avisan bien, usan el cuadro estándar del navegador (feo, sin botón rojo claro) y hay unas 39 en la app. No se distingue visualmente "Cancelar" de "Eliminar".

**Propuesta**: un único cuadro de confirmación propio, con "Eliminar" en rojo y "Cancelar" al lado. Para borrados grandes (un viaje con fotos), pedir escribir el nombre del viaje o ofrecer "Deshacer" unos segundos.

### F. Importar desde el móvil: demasiado técnico
Es el paso más importante para empezar a usar la app, y es el más difícil de entender:

- Aparecen textos como `DCIM/AudioPhotoApp/videos`, "MTP", "Modo Dynamics", "Ruta híbrida".
- Se piden decisiones sin ayuda: "Reloj Xiaomi", "Solo Audio-Foto", "Ruta híbrida inteligente".
- La ventana de importación existe **duplicada** en Inicio y en Recuerdos (misma pantalla repetida): cualquier mejora hay que hacerla dos veces y pueden quedar distintas.
- El botón "Importar" se queda desactivado sin decir por qué (hay que decidir primero qué hacer con los vídeos, pero el motivo no se explica).

**Propuesta**:
1. Un solo asistente de importación en 3 pasos con barra de avance: *Elegir carpeta → Revisar qué se va a importar → Confirmar*.
2. Lenguaje cotidiano: "Vídeos de tu móvil", "¿Quieres incluirlos?".
3. Preseleccionar la opción recomendada y ocultar los detalles técnicos en "Ver opciones avanzadas".
4. Si "Importar" no está disponible, escribir al lado el motivo.
5. Al terminar: mensaje "Importado ✓ – Ver viaje" en vez de dejar al usuario en la lista.

### G. Planificar con IA: la clave de la API aparece sin que el usuario lo espere
El asistente sirve para planificar, pero al entrar el usuario ve:
- "🔴 Clave de Gemini AI Studio no configurada" (dos veces),
- "Sesión a1b2c3d4 · Google Gemini 3.6 Flash",
- "Consumo de tokens", "ms de respuesta", botones de JSON.

Es información de programador. El usuario normal quiere "contar el viaje y que se lo organice".

**Propuesta**: ocultar tokens, ID de sesión y JSON dentro de un apartado "Avanzado". La clave de la IA, explicada una sola vez con una frase y un enlace de cómo obtenerla; si falta, un aviso amable en vez de una ventana emergente. Las sugerencias ("3 días en Barcelona con cultura…") como botones que rellenan el mensaje.

### H. Formularios demasiado básicos
El formulario de **Nuevo viaje** es una lista de campos sin apenas diseño: etiquetas con dos puntos, calendarios del navegador, selección de archivo sin zona para arrastrar, y un reproductor de audio por si acaso. No indica qué es obligatorio salvo un asterisco en un campo, no valida que la fecha de fin sea posterior a la de inicio, y el botón dice "Agregar viaje".

**Propuesta**: formulario en una sola columna con títulos claros, ayuda corta bajo cada campo, mensaje rojo junto al campo si falta algo, y que "Fecha de fin" no deje elegir antes del inicio. Botón "Guardar viaje". Cambiar el texto "Imagen actual: nombre-de-archivo.jpg" por la miniatura de la foto.

### I. Pantalla de archivos de una actividad: demasiadas herramientas a la vez
Arriba hay 6 botones seguidos: *Visión Total (IA)*, *Foto Testigo (IA)*, *Importar JSON*, *Asignar GPS*, *Fechas Auto*, *Separar Días*. Para un usuario normal no es obvio qué significa "Foto Testigo" ni cuándo usar cada uno, y algunos cambian datos del viaje (fechas, itinerarios) sin avisar claramente.

**Propuesta**: agruparlos en dos menús ("✨ Con IA" y "🛠️ Organizar") con una línea de explicación en cada opción, y pedir confirmación visible antes de acciones que modifican fechas o crean días.

### J. Álbum libro: barra con demasiados interruptores
La barra superior del álbum mezcla ~10 controles (play, vintage 3D, tipo de intro, pantalla completa, telemetría, mapas, distancia mínima, foto/animación, generar vídeos…) con iconos que cambian de significado según estén activados. Los textos de ayuda son largos ("Intro activa: Vídeo Cinemático MP4 (Estantería y Mesa con Velas)…").

**Propuesta**: dejar a la vista solo **Play, Pantalla completa y Volver**, y mover el resto a un único botón "⚙️ Ajustes del álbum" con etiquetas claras ("Intro: vídeo / 3D", "Mostrar mapas", "Mostrar km y hora").

### K. Datos técnicos y términos no traducidos
- "**Tracking importado**", "**GPX**", "**Dynamics**", "**Audio-Foto**", "**MTP**" aparecen en pantallas de usuario.
- En Ajustes: "Extraer geolocalización" no dice qué ocurre ni si cambia algo.
- En Mi Salud: "Tasa Metabólica Basal (BMR)", "Masa Libre de Grasa"… sin explicación; los valores vacíos salen como `--`.
- Viajes futuros muestra el estado tal cual (`migrado`, `planificado`), en minúsculas.

**Propuesta**: glosario sencillo ("ruta grabada" en lugar de "tracking GPX"), y una breve frase explicativa o icono "i" en los conceptos de salud. Estados con texto cuidado ("Planificado", "Ya realizado").

### L. Pantallas que dependen de estilos escritos "a mano" y no se adaptan igual
Hay muchos bloques con estilos incrustados directamente en la pantalla (≈250 repartidos, sobre todo en importación, archivos y editor de rutas). Esto hace que partes de la app luzcan distintas (colores azules propios, tamaños diferentes) y que sean difíciles de mantener coherentes en móvil y modo oscuro.

**Propuesta**: llevar esos estilos al sistema de diseño común para que botones, tarjetas y avisos se vean iguales en toda la app.

### M. Accesibilidad básica
- Muy pocas imágenes tienen texto alternativo (solo unas 7 en toda la app) y el texto gris claro `#8a929d` sobre fondo claro es difícil de leer.
- Algunos botones solo tienen icono sin nombre, lo que impide que un lector de pantalla los describa.
- Los emojis se usan como únicos indicadores (🟢/🔴), sin texto de apoyo.

**Propuesta**: subir el contraste de los textos secundarios, añadir descripciones a las imágenes y botones, y acompañar siempre el color con texto.

### N. Cabecera de navegación
El menú tiene 6 entradas (Inicio, Planificar, Futuros, Recuerdos, Mi Salud, Ajustes). En móvil pueden no caber y no queda claro dónde estoy ("Recuerdos" apunta a la ruta `viajes-previstos`). El pie de página ("Un espacio privado para planear viajes…") ocupa espacio sin aportar.

**Propuesta**: en móvil, barra inferior con 4–5 pestañas (Inicio, Planes, Mis viajes, Salud, Más); "Ajustes" dentro de "Más". Retirar o reducir el pie.

---

## 3. Mejoras rápidas (poco riesgo, mucho efecto)

1. Cambiar nombres de menús y títulos para que coincidan (punto A).
2. Poner texto junto a los iconos principales (punto B).
3. Cambiar "Agregar viaje" por "Guardar viaje", y corregir los textos sin tildes ("Anade", "Importacion", "geolocalizacion").
4. Sustituir las ventanas `alert` más comunes por avisos pequeños (punto D).
5. Mostrar el motivo cuando "Importar" está desactivado (punto F).
6. Estados de viaje con mayúscula y lenguaje claro (punto K).
7. Ocultar tokens/ID de sesión/JSON del asistente por defecto (punto G).

## 4. Mejoras de mayor calado (más trabajo)

1. Asistente de importación en pasos, único para toda la app (punto F).
2. Tocar tarjeta = abrir; acciones en menú "⋯" (punto C).
3. Cuadro de confirmación propio y "Deshacer" (punto E).
4. Menús agrupados en la pantalla de archivos y en el álbum (puntos I y J).
5. Navegación inferior en móvil (punto N).
6. Revisión de accesibilidad y modo oscuro (puntos L y M).

---

## 5. Orden de trabajo sugerido

| Fase | Contenido | Esfuerzo |
|---|---|---|
| 1 | Textos, nombres, botones con etiqueta, avisos pequeños (puntos A, B, D, K y mejoras rápidas) | Bajo |
| 2 | Importación en pasos + asistente IA más sencillo (F, G) | Medio |
| 3 | Tarjetas y acciones (C), confirmaciones (E), formulario de viaje (H) | Medio |
| 4 | Archivos y Álbum con menús agrupados (I, J) | Medio-alto |
| 5 | Navegación móvil, accesibilidad y limpieza de estilos (L, M, N) | Alto |

---

## 6. Coordinación con AudioPhoto

La importación depende de lo que exporta AudioPhoto (ZIP/`manifest.json`). Cualquier mejora del asistente de importación (punto F) se puede acompañar de un mensaje más claro desde AudioPhoto (por ejemplo, un resumen "Esta ruta tiene 42 fotos y 3 vídeos") para que el usuario llegue a Travel con menos decisiones por tomar. Lo decidimos cuando lleguemos a esa fase.

---

## 7. Preguntas para ti antes de empezar

1. ¿Usas Travel sobre todo en **móvil** o en **ordenador**? Cambia la prioridad de los puntos B, C y N.
2. ¿Quién la va a usar, solo tú o también familiares/amigos? Si son otros, los puntos F, G y K suben de prioridad.
3. ¿La pantalla antigua "Mis recuerdos" (`/recuerdos`) la puedo retirar?
4. ¿Qué pantalla te resulta más incómoda ahora mismo? La empezamos por ahí.
