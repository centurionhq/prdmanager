---
name: Presentación para invertir o aprobar
when: Pedir inversión o aprobación de una iniciativa
kinds: deck
origin: adapted
status: ready
---

# Presentación para invertir o aprobar

Problema, solución, por qué ahora, plan, números y el pedido. Cada diapositiva es una `<section class="slide">` directa del `<body>`, con su propio `id`; lo que dice el orador va en un `<aside class="notes">` dentro de ella.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Orden: portada, problema, solución, mercado o impacto, plan, costo, riesgos y pedido.
3. Las cifras de mercado y proyecciones llevan fuente y supuestos en las notas.
4. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
