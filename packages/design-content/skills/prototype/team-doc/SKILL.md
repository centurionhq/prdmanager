---
name: Documento de equipo
when: Acta, especificación de producto o instructivo de operación
kinds: document
origin: adapted
status: ready
---

# Documento de equipo

Un documento de trabajo del equipo: acta de reunión, especificación o instructivo. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Di cuál de los tres es antes de escribir: acta, especificación o instructivo.
3. Acta: asistentes, decisiones y acciones con responsable. Especificación: problema, alcance y criterios. Instructivo: cuándo usarlo, pasos y cómo volver atrás.
4. Escribe en frases cortas y en voz activa.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
