---
name: Página de documentación
when: Explicar cómo se usa algo, con índice lateral y ejemplos
kinds: web_prototype, document
origin: adapted
status: ready
---

# Página de documentación

Una página de documentación con navegación, artículo e índice de la página. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Lista las secciones antes de escribir: van en la navegación y en «En esta página».
3. En escritorio, tres columnas; en el móvil, una sola con el índice arriba.
4. Los ejemplos de código van en `<pre>` con fuente monoespaciada y desplazamiento propio.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
