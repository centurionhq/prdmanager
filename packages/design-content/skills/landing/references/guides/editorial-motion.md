# Página larga en capítulos

Adaptado de `skills/gpt-tasteskill` (MIT, Copyright (c) 2026 Leonxlnx). Reescrito para Centurion: un diseño no corre scripts ni carga nada de afuera.

Para piezas de gran impacto. El original anima con una librería de scroll; aquí el movimiento es sólo CSS.

## Estructura

Barra de navegación, **atención** (héroe ancho), **interés** (rejilla de piezas), **deseo** (una sección de desarrollo con texto grande), **acción** (cierre con un llamado claro). Secciones con mucho aire vertical.

## Regla del titular

Como máximo tres líneas: contenedor ancho y `font-size: clamp(2rem, 5vw, 4.5rem)`.

## Héroe (elige uno según el contenido)

1. Centrado amplio con dos llamados.
2. Asimétrico: texto a un lado, una figura en SVG que lo invade desde abajo.
3. Mitad y mitad editorial, con mucho espacio negativo.

Sin sellos flotantes sobre el texto, sin píldoras bajo el héroe y sin cifras en él.

## Rejilla sin huecos

Usa `grid-auto-flow: dense` y verifica que las columnas de cada fila sumen el ancho total. De tres a cinco tarjetas intencionales valen más que ocho.

## Antes de entregar

Declara en una línea qué héroe, qué tipografía y qué componentes elegiste, y varía respecto del diseño anterior de la conversación.
