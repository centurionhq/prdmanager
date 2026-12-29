---
name: Informe
when: Un informe con hallazgos, cifras y conclusiones
kinds: document, dashboard
origin: adapted
status: ready
---

# Informe

Un informe que empieza por la conclusión y muestra de dónde salen las cifras. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Escribe el resumen primero: qué pasó, qué importa y qué se pide.
3. Cada cifra lleva su período, su unidad y su fuente.
4. Los gráficos se dibujan con SVG en línea y repiten el dato en una tabla.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

## Guías

Si hay que decidir a partir de evidencia de investigación, lee `references/guides/decision-room.md`.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
