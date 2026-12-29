---
name: Charla técnica
when: Explicar una decisión o un sistema a quien programa
kinds: deck
origin: adapted
status: ready
---

# Charla técnica

Contexto, problema, opciones, decisión y consecuencias, con código corto. Cada diapositiva es una `<section class="slide">` directa del `<body>`, con su propio `id`; lo que dice el orador va en un `<aside class="notes">` dentro de ella.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Di primero qué va a saber la audiencia al terminar.
3. El código cabe en la diapositiva: hasta doce renglones, en `<pre>`.
4. Los diagramas se dibujan con SVG en línea.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
