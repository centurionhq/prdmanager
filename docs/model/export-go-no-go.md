# Vista previa y exportaciones de diseño en Rust: go/no-go (WO-1351)

Fecha: 2026-12-30. Prototipo: `tests/export-proof/` (crate aparte, con su propio workspace; no toca el
producto). Se reproduce con `tests/export-proof/run.sh`.

## Veredicto

**GO con condiciones.** Rust puede producir lo mismo que Node en la vista previa y en los formatos
probados, conduciendo el mismo `chrome-headless-shell` dentro de los mismos `bwrap` y `systemd-run`.
El punto difícil, PowerPoint, sale con un escritor propio; **no se abrió en Microsoft PowerPoint**.

No es un "ya está portado". Antes de reemplazar a Node hay que cumplir:

1. **Abrir los `.pptx` en PowerPoint real** (y Keynote o Google Slides si importan). Es la condición que
   puede cambiar el veredicto para ese formato.
2. **Parchar `html5ever`** (copia propia, como se decidió con `yrs`) para cortar en 256 atributos por
   etiqueta. Sin eso, 90.000 atributos en una etiqueta cuestan 14,7 s de CPU; parse5 los corta en 1 ms.
   El prototipo lo acota con un presupuesto de 1 s, que es un parche provisorio y depende de la máquina.
3. **Fijar `html5ever = "=0.36.1"`** y dejar la comparación contra parse5 como prueba permanente mientras
   existan los dos. Desde 0.38 parsea `<select>` de la forma nueva y diverge (169 de 4.064 casos).
4. **Resolver aparte la edición de diseños**, que no es parte de esta WO pero sí de "backend en Rust":
   `deck.ts`, `element-ids.ts`, `source-patches.ts`, `slide-operations.ts`, `block.ts` y `tokens.ts`
   usan las posiciones en el fuente que da parse5 (`sourceCodeLocation`), y `html5ever` no las da. Esto
   no se probó y puede ser más trabajo que las exportaciones.

## Resultados frente a Node

54 diseños (las plantillas y semillas del repo, los HTML maliciosos de las pruebas, y cuatro propios:
dos presentaciones, uno de varios archivos, uno animado). Imágenes, PDF, video y PPTX se hicieron sobre
7 de ellos.

| Qué | Resultado |
|---|---|
| Saneador HTML (54 pantallas reales y 4.000 sopas de etiquetas) | 4.063 de 4.064 idénticos byte a byte |
| Saneador de SVG y de CSS | 4.064 de 4.064 |
| HTML autónomo, componente React | 54 de 54 idénticos |
| ZIP y paquete de entrega | 54 de 54 con las mismas entradas y contenidos (cambia el envoltorio del ZIP) |
| PNG en escritorio, tablet y móvil | 18 de 21 idénticos; los 3 restantes son el diseño animado, que también difiere de Node contra Node |
| PDF | 7 de 7 idénticos píxel a píxel en la corrida limpia; el animado varía según el instante |
| WebM | Misma duración (2 s), 1280×720, VP8, 30 fps; los bytes no coinciden, tampoco de Node contra Node. No se comparó cuadro a cuadro |
| PPTX (2 presentaciones, 7 diapositivas) | Mismo texto, cajas (EMU), formato, colores, fuentes, viñetas y notas; fondos PNG idénticos; LibreOffice dibuja ambos sin diferencia de píxeles |
| Vista previa | Acepta el token firmado por Node y rechaza el alterado, el de otro secreto y el vencido; CSP idéntica; 54 de 54 páginas idénticas |
| Regla de direcciones (SSRF) | 3.013 de 3.013 iguales a `isPublicAddress` |

La única diferencia del saneador es una sopa artificial con `</select>` dentro de un `<svg>` en una
tabla. Lo que sale sigue pasando por la lista de permitidos.

## Aislamiento y límites

Comprobado en Rust:

- Una página con `<img>`, hoja de estilo, `<iframe>` y `fetch` hacia un servidor local: 0 conexiones al
  hacer PNG, PDF, DOM y video. Control sin `bwrap`: 1 conexión.
- El plazo mata el grupo de procesos entero; el tope de 1 GiB mata (137); `--fsize` corta un archivo de
  300 MiB; una salida de 21 MiB o que es un enlace se rechaza; `$HOME/.ssh` no se ve y solo hay `lo`.
- Los topes del marcado (profundidad, elementos, reubicaciones en tablas, atributos copiados) se
  implementaron en un `TreeSink` propio. El de atributos por etiqueta es la condición 2.
- El proyecto mantiene `unsafe_code = "forbid"`: los descriptores 3 y 4 del depurador se pasan con `sh`,
  y el grupo de procesos con `std` y `rustix`.

Dentro del sandbox el conductor del video es el mismo binario de Rust: ya no hace falta montar `node`.

## Memoria

| | Node | Rust |
|---|---|---|
| En reposo: proceso pelado | 41 MiB | no medido por separado |
| En reposo: módulos de exportación cargados (compilados) | 81 MiB | 3,4 MiB (prototipo) |
| En reposo: además `pptxgenjs` y `playwright-core` (se cargan al usarse y quedan) | 150 MiB | 3,4 MiB |
| Pico del proceso anfitrión, todas las exportaciones | 350 MiB (con `tsx`, inflado) | 7 MiB |
| Pico del sandbox, PNG | 119 MiB | 119 MiB |
| Pico del sandbox, PDF | 102 a 104 MiB | 103 a 108 MiB |
| Pico del sandbox, video | 165 MiB | 153 MiB |

Los picos del sandbox son `memory.peak` del cgroup, leído cada 5 ms; incluyen caché de páginas y una
corrida de Rust llegó a 206 MiB en PNG sin repetirse. **El navegador domina y Rust no lo cambia.** Lo que
se gana es en el proceso del servidor. Los 3,4 MiB son de un prototipo sin base de datos ni HTTP: no son
el consumo del servidor final. Los tiempos son equivalentes (33 a 47 s el juego completo en Node, 39 a
43 s en Rust).

## PowerPoint: opciones

| Opción | Fidelidad | Costo y riesgo |
|---|---|---|
| **Escritor propio en Rust (probado)** | El texto lo ubica el mismo `LAYOUT_SCRIPT`, que corre en Chromium, y el fondo es la misma imagen. Iguales a Node en lo medido | Unas 460 líneas más las partes fijas de `pptxgenjs` (MIT, en `fixtures/pptx-skeleton/`). El riesgo es la compatibilidad con PowerPoint, que `pptxgenjs` ya tiene probada y este escritor no |
| `pptxgenjs` dentro de Chromium, conducido desde Rust (no probado) | El mismo archivo que hoy, salvo diferencias entre sus builds de Node y de navegador | Mantiene una dependencia de JavaScript como recurso estático. Es el plan B si PowerPoint rechaza algo |
| Una librería de Rust, p. ej. `ppt-rs` 0.2.40 (solo se miró su ficha) | Desconocida: está orientada a convertir Markdown | No evaluada contra cajas absolutas, notas y numeración |
| Dejar Node para el PPTX | La actual | Contradice la premisa de backend en Rust |

La fidelidad del formato frente al diseño no cambia respecto de hoy: el texto es editable, lo que no se
puede convertir queda en la imagen de fondo, y en otra máquina sin la fuente el texto puede cortar
distinto. LibreOffice muestra un corrimiento vertical de unos pocos píxeles frente a Chromium, igual con
los dos escritores.

El escritor propio no repite dos rarezas de `pptxgenjs` (varios `a:pPr` por párrafo y `slideMaster`
declarados que no existen) y no genera notas vacías.

## Sin probar

- Microsoft PowerPoint, Keynote y Google Slides.
- Exportación a Markdown (lee la base de datos; no usa el renderizador).
- `tokens.json` y `tokens.css` del paquete de entrega con un design system.
- Cola de trabajos, cuotas, permisos, cancelación y el sondeo de disponibilidad del renderizador.
- La vista previa servida por HTTP (caché, límite de pedidos, puente con datos en vivo): se compararon
  funciones, no un servidor.
- El cliente de salida HTTPS con la dirección fijada; solo se portó la regla de direcciones.
- El extractor de texto de PDF y `renderer.ts` (capturas para la crítica), que usan los mismos envoltorios.
- Otra máquina, CI y fuentes distintas de las de esta.
