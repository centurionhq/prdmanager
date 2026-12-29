---
name: Página de precios
when: Comparar planes y sus diferencias
kinds: landing, web_prototype
origin: adapted
status: ready
---

# Página de precios

Planes en tarjetas, una tabla comparativa y preguntas frecuentes. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Define cuántos planes hay y qué los distingue antes de dibujar.
3. Marca como recomendado uno solo, y sólo si el pedido lo dice.
4. Los precios salen del pedido o del documento; si faltan, «[dato pendiente]».
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
