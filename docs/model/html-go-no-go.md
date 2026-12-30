# HTML de diseños en Rust: go/no-go (WO-1358)

## Veredicto

**GO, con condiciones.** Rust puede dar los mismos ids de elemento, parches idénticos byte a byte y el mismo
saneado que `packages/server/src/design`, sin coste cuadrático en el marcado hostil probado. No sale con los
crates tal como se publican:

1. **html5ever 0.36.1 parcheado** (`tests/html-proof/html5ever.patch`, ~200 líneas de diff) y, en producción,
   vendorizado en el repo. Pasa a ser código nuestro: las correcciones de upstream se traen a mano.
2. **html5gum 0.9.2** como tokenizador, porque html5ever no da posiciones.
3. Portar lo que este prototipo no portó (abajo) y repetir el diferencial antes de retirar Node.
4. Mientras convivan, un solo lado indexa y parchea cada diseño. Hay diferencias en marcado roto (abajo) que
   pueden dar ids o parches distintos.

"Igual" es respecto de parse5 8.1.1, no de un navegador.

## Qué se probó

El prototipo está en `tests/html-proof/` (un workspace propio, fuera del build del producto; `unsafe`
prohibido). `diff.ts` llama al TypeScript del producto y al binario Rust con las mismas entradas y compara:

- el árbol: nombres, espacios de nombres, atributos, texto y las posiciones UTF-16 que da parse5;
- `assignElementIds`, incluido el arrastre de ids al reescribir una pantalla (con ids numerados en vez de
  aleatorios);
- `applySourcePatch`: `set-text`, `set-style`, `set-attributes`, `remove`, `move` y `replace-element` (el que
  recibe HTML escrito por el modelo), comparando el resultado byte a byte o el código de rechazo;
- `sanitizeDesignHtml` y `sanitizeSvg`, byte a byte;
- aparte, que la salida saneada de cada lado, releída con parse5, no tenga elementos fuera de la lista,
  manejadores ni referencias externas.

```sh
cd tests/html-proof && ./prepare.sh && cargo build --release -j 2 && cd ../..
npx tsx --conditions=@prdm/source tests/html-proof/diff.ts 4000 1500 1   # sopa, mutantes, semilla
npx tsx --conditions=@prdm/source tests/html-proof/hostile.ts
```

## Resultados

Con las plantillas, sistemas, lienzos y fixtures maliciosos del repo (223 ficheros), sus versiones CRLF, sus
reescrituras mutadas y 6 casos de ficheros embebidos y SVG: **0 diferencias** en árbol, ids, saneado y SVG, y
**0 en unos 7.700 parches**. Ninguna salida insegura.

Fuzz, dos semillas, cada una con 1.500 mutantes de pantallas reales y 4.000 sopas de etiquetas:

| | semilla 1 | semilla 7 |
|---|---|---|
| Árbol distinto (mutantes / sopas) | 1 / 20 | 0 / 24 |
| Ids distintos | 1 / 0 | 0 / 0 |
| Saneado distinto | 1 / 0 | 0 / 0 |
| Casos con algún parche distinto | 1 / 4 | 0 / 6 |
| Salida insegura (Rust o Node) | 0 | 0 |

De unos 54.000 parches por semilla, menos de 10 difieren: Rust rechaza lo que Node aplica (como mucho 3),
aplica lo que Node rechaza (como mucho 5) o escribe otros bytes (como mucho 1).

`sanitizeSvg` solo se comparó sobre entradas HTML y los casos escritos a mano: el repo no tiene `.svg`.

## Diferencias con parse5

Las que quedan, todas en marcado mal formado:

- Posición del texto que empieza con una referencia de carácter sin `;` o tras un NUL: parse5 la da más
  corta. No se imitó.
- `<template>` dentro de una tabla: html5ever conserva otros elementos que parse5. Es la diferencia de
  saneado encontrada (un `<tr></tr>` vacío que Rust no emite).
- Contenido MathML o SVG con formato mal anidado en tablas: el árbol puede quedar en otro orden.
- `<![CDATA[…]]>` en contenido ajeno: algún parche se rechaza en un lado y no en el otro.

Las que hubo que imitar en el driver o en el parche, porque son de parse5 y no del estándar:

- Los elementos se cierran con la última **etiqueta** leída, nunca con texto ni comentarios.
- Al final del fichero, `<html>` y `<body>` solo reciben posición final si `<html>` estaba escrito.
- `<?…>` es un comentario (html5gum lo trata como instrucción de procesamiento).
- Los clones de formato reconstruidos heredan la posición de su etiqueta; los de la *adoption agency* no
  tienen posición.

**La versión de html5ever importa.** Desde 0.38 implementa el `<select>` personalizable del estándar; parse5
8.1.1 no. Con 0.40.1 el saneado difería de Node en `<select>`. Actualizar parse5 o html5ever por separado
rompe la paridad: se actualizan juntos y con el diferencial delante.

## El saneador

Es el mismo algoritmo sobre las mismas listas, incluido el escáner de CSS, con `regex` (tiempo lineal). En
`replace-element` pasa lo mismo: fragmento, comprobación de cada elemento y atributo, y solo el serializador
escribe. No es más estricto que el de Node; es igual salvo lo listado arriba.

## Coste

Los límites de `parse.ts` se aplican igual, y el driver corta la lectura en cuanto se supera uno. Con 37
formas hostiles a 256 KiB y 1 MiB, los dos lados sirven la misma salida o rechazan los dos. El peor saneado
en Rust a 1 MiB fue de unos 130 ms y creció linealmente. Los tiempos se midieron con la máquina cargada: sirven
para ver la forma de la curva, no para afirmar que Rust sea más rápido. En las pantallas reales medidas está en
el mismo orden que Node.

## Lo descartado

- **lol_html**: reescribe en streaming y no construye árbol. Los ids y los parches dependen de él (etiquetas
  implícitas, *foster parenting*, *adoption agency*). No se prototipó.
- **lightningcss**: reescribe la hoja entera y no es un filtro; la salida dejaría de ser la de Node. No se
  prototipó.
- **html5ever solo**: no da posiciones.
- **El adaptador `tree-builder` de html5gum**: fija html5ever 0.29, descarta las posiciones y tiene `todo!()`.

## Sin verificar

- Ningún navegador real abrió la salida saneada. parse5 y esta versión de html5ever usan el `<select>`
  antiguo, así que la relectura de un navegador con el nuevo no está comprobada en ninguno de los dos lados.
- Sin portar: `set-rich-text`, `set-block`, `tokens.ts`, `deck.ts`, `slide-operations.ts`,
  `embeddedReferences`, `locateElement`, `element-css.ts`.
- Surrogates sueltos (una cadena de JavaScript puede tenerlos y una de Rust no).
- Memoria máxima, avisos de seguridad de html5ever 0.36.1 (no se corrió `cargo audit`) y cómo se integra con
  el servidor.
