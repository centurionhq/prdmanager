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

Desde SDD-160 la vista de una pantalla por vez queda reemplazada por el lienzo (sección siguiente); el resto de
esta fase (archivos, design system, trabajos) sigue vigente.

## Lienzo: diseñar desde el chat (WO-1122, SDD-160; reemplaza las placas de WO-947)

**Aprobado por el usuario (2026-12-28).** Placas `Construir-Lienzo*.dc.html`, página «PRD-046 · Lienzo (SDD-160)»:
-Chat (inicio y pedido), el lienzo, -Editar y -Comentar a 1440 x 960; -Mobile a 375 x 812 («Estado» y «Vista»).
Las `Construir-Editar*` se quitaron: suponían una pantalla por vez.

- **L1 · Se empieza en el chat centrado**, con o sin documento. El lienzo aparece a la derecha con el primer diseño.
- **L2 · Pestañas fijas:** Documento, Diseño, Archivos y Design system. No hay pestañas por diseño.
- **L3 · Acomodo automático:** una fila por diseño y un marco por archivo `.html`; dispositivo común (1280, 768, 375).
  No hay arrastre para reordenar ni posiciones guardadas.
- **L4 · Una sola pantalla activa** (contorno y «activa (Esc)»). Elegir, editar, comentar y anotar actúan sobre ella.
- **L5 · Navegar:** rueda o arrastre, pellizco, flechas, +, −, «Ajustar todo», «100 %» e «Ir a pantalla». A 375 px
  «✥» muestra flechas: todo lo que se hace arrastrando tiene botón.
- **L6 · Lo elegido viaja al chat** como chip: diseño, pantalla y elemento.
- **L7 · Deshacer y rehacer son del diseño activo** y el botón lo nombra. Ante un conflicto se relee y se conserva
  lo escrito.
- **L8 · Ver una versión anterior** dibuja su fila en sólo lectura. Comparar son dos marcos lado a lado; las
  variantes son filas. Elegir y restaurar se confirman en el chat.
- **L9 · Comentarios como pines**; el panel junta los de todas las pantallas y lleva a cada una.
- **L10 · Fuera de vista quedan marcadores con nombre**; una pantalla que no carga lo dice y reintenta.
- **L11 · A 375 px** se alterna «Conversación / Lienzo»; inspector, capas, comentarios y versiones son un cajón.

Edición en vivo, paso a paso (`Construir-Lienzo-Edicion*.dc.html`, «Estado» 01 a 20; WO-1158, SDD-161 y SDD-162).
El comportamiento y la barra flotante (E-7 a E-10, dibujada a partir de una referencia suya) están **aprobados por el
usuario (2026-12-28)**.

- **E-1 · Un clic elige el elemento:** contorno, rótulo, barra flotante y chip en el campo del chat.
- **E-2 · A mano,** texto, estilos y atributos se ven al instante y se guardan al confirmar el campo, sin gastar
  tokens; mover o eliminar se ve al guardar. Quedan a la vista antes, ahora y «Deshacer».
- **E-3 · Hablando,** el pedido sobre el elemento se aplica directo, sin tarjeta de confirmación; el elemento se
  marca «cambiando», se puede detener, se actualiza en el lugar y queda señalado.
- **E-4 · «Deshacer» del chat** sirve mientras ese cambio sea el último del diseño (con «Rehacer» después); si no,
  lleva a Versiones.
- **E-5 · Conflicto:** a mano se relee y se conserva lo escrito; el agente relee y reintenta una vez, y si vuelve a
  chocar no guarda y lo dice.
- **E-6 · Un estilo compartido** (una variable como el color de acento) cambia todas las pantallas de un diseño y
  ninguna de otro, a mano (WO-956) o pidiéndolo en el chat (SDD-162). Por chat se aplica directo, con el diseño
  activo como alcance; el agente dice cuántas pantallas cambió y qué valores escritos sin variable quedaron igual.
  Un solo «Deshacer» revierte todo, con la regla de E-4.
- **E-7 · La barra cambia según el elemento** (texto, botón, imagen, contenedor) y está anclada arriba de él; sin
  lugar, pasa abajo. Se dibuja fuera del iframe con componentes y tokens de Centurion. Ajustes abre el inspector.
- **E-8 · A 375 px** queda una fila con lo principal y «Más», con controles de 44 px.
- **E-9 · Teclado:** es un `toolbar` con un solo punto de tabulación; Alt+F10 lleva a la barra, las flechas recorren,
  Esc vuelve al elemento y cada control tiene nombre.
- **E-10 · Candado:** un elemento bloqueado no lo cambia el agente ni la edición a mano hasta que una persona lo
  desbloquee. Lo especifica SDD-163: protege el
  marcado del elemento, no los estilos ni variables compartidos.

Sin dibujar respecto de SDD-163 (B-01, WO-1167): la selección de un rango de texto. Y a 375 px las placas anclan la
barra al elemento, mientras SDD-163 la describe fija abajo.

En las fases 4 a 7 (S, C, X y V, aprobadas el 2026-12-28), la edición de un elemento usa la barra flotante aprobada
(E-7 a E-10).

## Fase 4: design system completo (WO-999)

**Aprobado por el usuario (2026-12-28).** Placas `Construir-Sistema*.dc.html`, página «PRD-046 · Design system (fase 4)»: a 1440 x 960 y 375 x 812. El chat
queda al centro y el resultado sale a la derecha; a 375 px se alterna «Conversación / Lienzo».

- **S1 · El catálogo y el editor viven en la pestaña «Design system»**, sin pantalla aparte.
- **S2 · Una categoría por vista**; el contraste va escrito, no sólo en color. Avisa y ofrece un valor, sin impedir guardar.
- **S3 · El error del servidor aparece junto al campo** y lo escrito no se pierde.
- **S4 · Componentes sólo en un marco aislado**; nunca entran en la interfaz.
- **S5 · Deshacer y restaurar crean versión nueva.** Un aprobado se duplica a borrador para cambiarlo.
- **S6 · Crear, fijar, aprobar, exportar e importar se piden en el chat** y se confirman con una tarjeta. Aprobar
  pide rol admin y repite los avisos; el agente no aprueba.
- **S7 · Desde archivos se informa qué se reconoció** antes de crear. Importar entra como borrador; ante un archivo
  hostil no se importa nada y se lista el motivo.
- **S8 · Componente nuevo:** tokens de color (claro, oscuro, contraste).

## Fase 5: catálogo, contenido propio, decks, memoria y bifurcar (WO-1022)

**Aprobado por el usuario (2026-12-28).** Placas `Construir-Catalogo*.dc.html` y `Construir-Deck*.dc.html`, página «PRD-046 · Catálogo y decks (fase 5)»: a 1440 x 960 y 375 x 812. El chat
queda al centro y el resultado sale a la derecha; a 375 px se alterna «Conversación / Lienzo».

- **C1 · Catálogo, Galería, Propios y Preferencias** son secciones de la pestaña «Catálogo»; lo no disponible dice
  el motivo y no se ofrece al agente.
- **C2 · Lo propio se revisa como texto plano**, nunca renderizado. Un cambio vuelve a «Pendiente».
- **C3 · Carga rechazada entera**, con el motivo de cada archivo.
- **C4 · Las diapositivas son marcos del lienzo**; notas y acciones al costado. Reordenar tiene botones y teclado.
  Borrar no descarta comentarios y ofrece deshacer en el chat.
- **C5 · Presentar:** vista del orador en el panel y proyección sin notas en otra ventana.
- **C6 · Recordar, borrar, cargar y aprobar** son tarjetas en el chat.
- **C7 · «Bifurcar desde acá»** está bajo el mensaje; la lista dice de dónde salió cada conversación.

## Fase 6: exportar, adjuntos e importar (WO-1056)

**Aprobado por el usuario (2026-12-28).** Placas `Construir-Exportar*.dc.html` y `Construir-Importar*.dc.html`, página «PRD-046 · Exportar e importar (fase 6)»: a 1440 x 960 y 375 x 812. El chat
queda al centro y el resultado sale a la derecha; a 375 px se alterna «Conversación / Lienzo».

- **X1 · Exportar se pide en el chat;** formatos y descargas van al costado del lienzo.
- **X2 · Deshabilitado se ve y dice por qué** (sin aislamiento no hay PNG, PDF ni PPTX).
- **X3 · Exportar es un trabajo en cola** con progreso y cancelar en el chat; las descargas vencen.
- **X4 · La entrega a desarrollo da un enlace** que agrega la persona; nada se escribe en el repositorio.
- **X5 · Adjuntos como chips** en el campo de chat, con aviso de que el modelo no ve imágenes.
- **X6 · Importar se pide en el chat**; la vista previa aparece en el lienzo y la tarjeta dice qué se quitó.
- **X7 · Red apagada, sin token de Figma o destino interno** se explican en el chat y no dejan continuar.
- **X8 · Las marcas sobre una pantalla** muestran el texto que recibe el agente.

## Fase 7: medios, animación y video, datos vivos y boceto (WO-1090)

**Aprobado por el usuario (2026-12-28).** Placas `Construir-Vivo*.dc.html`, página «PRD-046 · Vivo y medios (fase 7)»: a 1440 x 960 y 375 x 812. El chat
queda al centro y el resultado sale a la derecha; a 375 px se alterna «Conversación / Lienzo».

- **V1 · Medios a la vista y deshabilitados**, cada uno con su motivo (R16.1 queda sin construir).
- **V2 · Animación, tablero y boceto son marcos del lienzo**, con sus controles al costado. Con movimiento reducido
  la animación empieza en pausa.
- **V3 · Video WebM** con máximos escritos; sin aislamiento, deshabilitado con el motivo.
- **V4 · Fuentes de datos en la pestaña «Datos»**, sólo para administradores. La credencial se carga en el
  formulario, nunca en el chat, y no se vuelve a mostrar.
- **V5 · El tablero dice la frescura**; una fuente caída deja «Sin dato», no un cero.
- **V6 · El aviso de quién ve los datos** está en la lista, al agregar y junto al tablero.
- **V7 · Boceto con descripción obligatoria**, que además es la alternativa de teclado.
- **V8 · No hay publicar ni enlace público** en ninguna placa (R13.5).

## Entrega de diseños a quien construye (WO-1209, SDD-168, FR-089)

 **Aprobado por el usuario el 2026-12-29**: «apruebo las pantallas y las recomendaciones». Placas `Construir-Entrega.dc.html` (1440 x 960) y `-Mobile` (375 x 812), página
«PRD-046 · Entrega de diseños (SDD-168)». Toda acción se pide en el chat y se confirma con una tarjeta; el lienzo sólo
muestra el estado.

- **EN-1 · Asociar y desasociar** son tarjetas. La fila del diseño dice a qué documento y sección pertenece.
- **EN-2 · El estado va en la fila:** «Sin documento», «Sin versión aprobada», «Aprobado: versión N» y «Hay cambios sin
  aprobar», siempre escrito además del cuadrado. No usa el amarillo andon.
- **EN-3 · Ver lo aprobado** dibuja la fila en sólo lectura, con «Volver a la actual».
- **EN-4 · Antes de publicar** se listan diseños, versión, sección y design system: en la tarjeta del chat y en la revisión
  del editor que ya existe (sin botones nuevos).
- **EN-5 · Comparar** pone aprobada y actual lado a lado, con la lista de pantallas modificadas, agregadas y quitadas.
  «Aprobar esta versión» está en la tarjeta y sólo para quien publica; el agente no aprueba.
- **EN-6 · Lo publicado antes** dice «Sin versión aprobada» y se aprueba con la misma tarjeta.

Decidido al aprobar (2026-12-29):

- La lista de diseños va en la tarjeta del chat y en la revisión del editor.
- Un diseño se saca de la publicación sólo desasociándolo.
- Desasociado, quien construye deja de verlo aunque tenga una versión aprobada; la aprobación queda registrada. Cambia lo
  que dejaba SDD-168 D7 con el índice de la WO: el servidor ya no lo incluye.
- Con una generación en curso se ofrecen las dos cosas: publicar con la terminada o esperar.
- «Hay cambios sin aprobar» se marca en azul.

## Estados que faltaban de fase 3 (WO-951, WO-955, WO-956, WO-963)

**Aprobado por el usuario (2026-12-29)**, con las recomendaciones. Placas `Construir-Pendientes.dc.html` y `-Mobile`, página «PRD-046 ·
Pendientes de fase 3».

- **PE-1 · HTML, atributos y archivo** (estados 01 a 04): un panel al costado, abierto desde el chat o el inspector, con
  el rechazo del servidor junto al código.
- **PE-2 · Mover** (05 a 08): dos variantes a elegir, posición libre con guías (05) u orden entre elementos (06).
  Teclado y botones (07) y «Deshacer» en el chat (08).
- **PE-3 · Ajustes** (09 a 11): escala, densidad y tema junto al acento, a mano (09) o por chat (10, se aplica directo
  como en E-6). Si el diseño no declara la variable, el agente ofrece agregarla (11).
- **PE-4 · Duplicar** (12 y 13): tarjeta con nombre; la copia queda sin documento y sin versión aprobada.

Decidido con la aprobación (2026-12-29):

- **PE-1:** el HTML se edita sólo pidiéndolo en el chat. No hay panel de código (no se construyen los estados 01 a 04
  como paneles).
- **PE-2:** mover es reordenar entre elementos (estado 06), sin posición libre (05 descartado). Por eso las flechas
  y los botones del estado 07 mueven antes o después, no de a píxeles.
- **PE-3:** escala, densidad y tema sólo por chat; se aplican directo con «Deshacer». El panel de ajustes a mano (09)
  queda como está: sólo el acento.
- **PE-4:** duplicar es una tarjeta con un campo de nombre; la copia queda sin documento y sin versión aprobada.
