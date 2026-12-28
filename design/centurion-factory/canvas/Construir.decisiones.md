# Construir conversando (PRD-046, fase 0)

Canvas previo a escribir React (R5.1). **Pendiente de aprobación del usuario.** La página del lienzo es
«PRD-046 · Construir conversando». Colores, tipografía y radios salen de `packages/app/src/styles/tokens.css`
(cada placa lleva la copia del bloque `:root`).

## Fase 1: entrada y conversación con documento vivo (WO-888)

Placas: `Construir-Chat-DireccionA.dc.html` y `-DireccionB.dc.html` (baja fidelidad), `Construir-Chat-Entrada.dc.html`
y `Construir-Chat.dc.html` (1440 x 960), `-EntradaMobile.dc.html` y `-Mobile.dc.html` (375 x 812).

- **P1 · Dirección A.** Barra del proyecto, conversación al centro y documento fijo de 600 px a la derecha. La B
  (conversación a todo el ancho, documento en un cajón) se descarta: esconde lo que el agente escribe y contradice
  la decisión 3 del PRD.
- **P2 · La entrada no crea nada.** Un campo de chat al centro; tipo, design system y plantilla son opcionales. Debajo,
  «Seguir donde dejaste» (R1.3).
- **P3 · El cambio del agente se marca en la sección** (fondo de agregado, regla verde, autor, hora y «Deshacer»).
- **P4 · Publicar es humano y queda deshabilitado** mientras falte un requisito; al lado dice cuánto falta.
- **P5 · A 375 px son dos vistas alternables** («Conversación» y «Documento»), con el recuento de cambios sin ver.
- **P6 · Componentes nuevos para el design system** (R5.2): hilo de conversación, campo de chat, lienzo con pestañas,
  bloque de sección del documento. Botones, insignias y pestañas son los que ya existen.

## Fase 1: estados (WO-889)

Placas: `Construir-Chat-Preguntas`, `-Plan`, `-Explorar`, `-Errores`, `-SinPermiso` y `-EstadosMobile`
(`.dc.html`). Las que tienen varios estados los eligen con la propiedad «Estado».

- **E1 · Nada se crea sin confirmar.** La tarjeta dice el tipo, el porqué y el título editable; hasta entonces el
  panel derecho dice «Todavía no hay documento».
- **E2 · Preguntas en una sola tarjeta**, con opciones como botones, contador y texto libre como alternativa.
- **E3 · El plan vive en el hilo**, con estado escrito además del color; «Detener» reemplaza a «Enviar».
- **E4 · Deshacer** está en la sección y el aviso en el hilo ofrece «Rehacer».
- **E5 · Si el usuario editó a mano, gana su texto**; el del agente queda para comparar.
- **E6 · Sin cupo** bloquea sólo el chat; el documento se sigue editando. No usa el amarillo andon, reservado a
  drift y parada de línea.

## Fase 2: diseño (WO-890)

Placas: `Construir-Diseno.dc.html`, `-Archivos`, `-Trabajos`, `-Sistema` (1440 x 960) y `-Mobile` (375 x 812).

- **D1 · El lienzo crece a 720 px** cuando hay diseños; la conversación conserva el resto.
- **D2 · Una pestaña por diseño**, entre «Documento» y «Archivos»; «Design system» al final.
- **D3 · Visor:** escritorio, tablet o 375 px, zoom de 50 a 150 %, vista previa o código, versión, pantalla y la
  sección que ilustra. La vista previa es un iframe aislado (R6.1); acá se dibuja.
- **D4 · Diseñar es opcional y se acepta.** Progreso por pasos, cancelar y cola visible (un trabajo a la vez).
- **D5 · Fallo, sin cupo y deshabilitado** dicen el motivo y no frenan el documento. Chat y diseño se miden aparte;
  los números de la placa son de ejemplo.
- **D6 · El selector de design system** no cambia la interfaz de Centurion (R10.8).
- **D7 · Fuera de estas placas** (fases posteriores): edición directa, comentarios, variantes, exportar.

## Fase 3: editar y colaborar (WO-947)

**Pendiente de aprobación del usuario.** Placas `Construir-Editar*.dc.html`, página «PRD-046 · Editar y colaborar
(fase 3)»: a 1440 x 960, Editar, Comentarios, Anotar, Versiones y Variantes; a 375 x 812, además, Capas. Son
placas quietas: el estado de cada una es el de su nombre.

Propuestas a mirar:

- **F1 · Editar toma toda la pantalla.** La conversación se guarda detrás de «← Conversación»: capas a la
  izquierda, diseño al centro e inspector a la derecha no entran junto al chat.
- **F2 · Cuatro modos excluyentes:** Ver, Editar, Comentar y Anotar.
- **F3 · El inspector ofrece tokens primero** y marca con texto lo que queda fuera de token (no sólo con color).
- **F4 · Mover y redimensionar tienen alternativa de teclado** y botones «Subir» y «Bajar».
- **F5 · Cada comentario dice su estado** (vigente, movido, desactualizado, perdido); ninguno se borra solo.
- **F6 · Anotar muestra el texto que se va a enviar** antes de adjuntarlo: el agente no ve imágenes.
- **F7 · Comparar es lado a lado** a 1440 y alternando versión a 375 px. Restaurar crea una versión nueva.
- **F8 · Variantes:** tres columnas a 1440 y una por vez a 375 px; las no elegidas quedan en el historial.
- **F9 · A 375 px inspector, capas, comentarios, marcas y versiones son una hoja inferior** que se cierra.

## Fase 4: design system completo (WO-999)

**Pendiente de aprobación del usuario.** Placas `Construir-Sistema*.dc.html`, página «PRD-046 · Design system
(fase 4)»: Sistema (catálogo), -Editar, -Historial, -Crear y -Transferir a 1440 x 960; -Mobile a 375 x 812. Los
estados se eligen con la propiedad «Estado».

- **S1 · El catálogo es pantalla completa**, no la pestaña angosta del lienzo (ésa sigue siendo el selector, D6).
- **S2 · Una pestaña por categoría**; color muestra claro y oscuro juntos con el contraste escrito, no sólo en color.
  El contraste insuficiente avisa y ofrece un valor, pero no impide guardar.
- **S3 · El error del servidor aparece junto al campo** y el valor escrito no se pierde.
- **S4 · Componentes sólo en un marco aislado** (borde punteado); nunca entran en la interfaz.
- **S5 · Deshacer y restaurar crean versión nueva.** Un aprobado se duplica a borrador para cambiarlo.
- **S6 · Aprobar pide confirmación y rol admin**; el diálogo repite los avisos de contraste. El agente no aprueba.
- **S7 · Crear desde conversación usa la tarjeta de confirmación** ya aprobada (E1); desde archivos informa qué se
  reconoció y qué no antes de crear. Sitio y repositorio quedan para la fase 6.
- **S8 · Importar entra siempre como borrador**; ante un archivo hostil no se importa nada y se lista el motivo.
- **S9 · A 375 px** las escalas se agrupan en «Escalas» y voz e imágenes comparten pestaña; diálogos como hoja inferior.
- **S10 · Componentes nuevos:** tokens de color (claro, oscuro, contraste) y hoja inferior si no la cubre `Drawer`.

## Fase 5: catálogo, contenido propio, decks, memoria y bifurcar (WO-1022)

**Pendiente de aprobación del usuario.** Placas `Construir-Catalogo*.dc.html` y `Construir-Deck*.dc.html`,
página «PRD-046 · Catálogo y decks (fase 5)»: a 1440 x 960 y, en las `-Mobile`, a 375 x 812.

- **C1 · Catálogo en tabla** con el estado y, si no está «Lista», el motivo en la misma fila. Lo no disponible se
  ve, pero no se ofrece al agente.
- **C2 · Catálogo, Galería, Propios y Preferencias** son pestañas de una misma pantalla.
- **C3 · Lo propio se revisa como texto plano**, nunca renderizado; la placa marca las declaraciones de permisos que
  se ignoran. Un cambio vuelve a «Pendiente». Editor sin rol: carga y mira, no aprueba.
- **C4 · Carga rechazada entera**, con el motivo de cada archivo.
- **C5 · Deck:** miniaturas a la izquierda, diapositiva en marco aislado, notas debajo y comentarios a la derecha.
  Reordenar tiene botones y teclado además de arrastrar. Borrar no descarta comentarios.
- **C6 · Presentar:** proyección sin notas y, aparte, vista del orador con la siguiente.
- **C7 · Recordar pide clic** (tarjeta como E1) y el texto se puede ajustar antes; borrar pide confirmación.
- **C8 · «Bifurcar desde acá»** está bajo el mensaje; la lista dice de dónde salió cada conversación.
- **C9 · Componente nuevo:** navegador de diapositivas (R5.2).

## Fase 6: exportar, adjuntos e importar (WO-1056)

**Pendiente de aprobación del usuario.** Placas `Construir-Exportar*.dc.html` y `Construir-Importar*.dc.html`,
página «PRD-046 · Exportar e importar (fase 6)»: a 1440 x 960 y, en las `-Mobile`, a 375 x 812.

- **X1 · Exportar es una columna junto al diseño**, no un menú flotante: caben el motivo, el progreso y las descargas.
- **X2 · Deshabilitado se ve y dice por qué** (sin aislamiento no hay PNG, PDF ni PPTX).
- **X3 · Exportar es un trabajo en cola** con progreso y cancelar; no frena el chat. Las descargas vencen.
- **X4 · La entrega a desarrollo da un enlace** que agrega la persona; nada se escribe en el repositorio.
- **X5 · Adjuntos como chips** dentro del campo de chat, con aviso de que el modelo no ve imágenes.
- **X6 · Importar es un diálogo con cuatro orígenes** y vista previa antes de crear, que dice qué se quitó.
- **X7 · La red apagada, sin token de Figma o un destino interno** se explican y no dejan continuar.
- **X8 · La captura con anotaciones** (R11.4) es para personas; muestra aparte el texto que recibe el agente.

## Fase 7: medios, animación y video, datos vivos y boceto (WO-1090)

**Pendiente de aprobación del usuario.** Placas `Construir-Vivo*.dc.html`, página «PRD-046 · Vivo y medios
(fase 7)»: a 1440 x 960 y, en `-Mobile`, a 375 x 812.

- **V1 · Medios a la vista y deshabilitados**, cada uno con su motivo. No hay costo ni tope diario porque no se
  genera (R16.1 queda sin construir).
- **V2 · Animación con reproducir, pausar y reiniciar**; con movimiento reducido empieza en pausa.
- **V3 · Video WebM** con máximos escritos; sin aislamiento, deshabilitado con el motivo.
- **V4 · Fuentes de datos** sólo para administradores; la credencial no se vuelve a mostrar.
- **V5 · El tablero dice la frescura** (actualizado, viejo, caído) arriba; una fuente caída deja «Sin dato», no un cero.
- **V6 · El aviso de quién ve los datos** está en la lista, al agregar y junto al tablero.
- **V7 · Boceto con descripción obligatoria**, que además es la alternativa de teclado.
- **V8 · No hay publicar ni enlace público** en ninguna placa (R13.5).
- **V9 · Componente nuevo:** lienzo de boceto.
