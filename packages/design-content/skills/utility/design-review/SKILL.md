---
name: Revisión de diseño
when: Criticar un diseño y mejorar lo más importante
kinds: web_prototype, dashboard, landing, document
origin: adapted
status: ready
---

# Revisión de diseño

Una revisión con puntajes y acciones: qué conservar, qué arreglar y qué sumar. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Lee el diseño que se revisa con las herramientas de archivos antes de opinar.
3. Puntúa jerarquía, claridad, consistencia, accesibilidad y contenido de 1 a 5, con la evidencia.
4. Si piden mejorar, cambia primero lo de mayor impacto y no rehagas lo que funciona.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
