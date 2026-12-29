---
name: App con progreso y logros
when: Pantallas de móvil con misiones, avance y recompensas
kinds: mobile_app
origin: adapted
status: ready
---

# App con progreso y logros

Una app de hábitos o aprendizaje: misiones del día, avance y logros. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Define qué acción real del usuario suma avance.
3. Tres pantallas como secciones: hoy, detalle de una misión y progreso.
4. El avance se escribe con números además de barras; no presiones con culpa ni cuentas regresivas.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
