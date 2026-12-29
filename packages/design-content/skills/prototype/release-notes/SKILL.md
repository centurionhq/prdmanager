---
name: Novedades de una versión
when: Contar qué cambió en una entrega, en una página
kinds: document
origin: adapted
status: ready
---

# Novedades de una versión

Una página con lo nuevo, lo arreglado y lo que hay que hacer. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Separa: nuevo, mejorado, arreglado y «qué tenés que hacer».
3. Cada renglón dice el efecto para quien usa, no el cambio de código.
4. Lo que rompe algo existente va arriba y con su aviso.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
