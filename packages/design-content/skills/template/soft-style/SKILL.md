---
name: Estilo suave con profundidad
when: Una interfaz amable, redondeada y con capas
kinds: web_prototype, landing
origin: adapted
status: ready
---

# Estilo suave con profundidad

Superficies en capas, radios generosos, sombras difusas y mucho espacio. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Define dos niveles de profundidad y úsalos siempre igual.
3. Radios amplios y coherentes entre contenedor y contenido.
4. Las transiciones son lentas y suaves, y se apagan con movimiento reducido.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
