---
name: Tablero de trabajo
when: Ver tareas u objetivos por estado y responsable
kinds: dashboard, web_prototype
origin: adapted
status: ready
---

# Tablero de trabajo

Columnas por estado con tarjetas, u objetivos con su avance. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Define los estados del equipo; no agregues columnas que nadie nombró.
3. Cada tarjeta dice título, responsable y fecha, y nada más si no se pide.
4. En el móvil las columnas se apilan; no hay arrastre porque no hay scripts.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
