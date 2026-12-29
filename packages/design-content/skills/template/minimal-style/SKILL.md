---
name: Estilo editorial sobrio
when: Una interfaz calma, casi de papel, con poca tinta
kinds: web_prototype, landing
origin: adapted
status: ready
---

# Estilo editorial sobrio

Fondo cálido y casi monocromo, tipografía que manda la jerarquía y bordes finos. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. La jerarquía sale del tamaño y el peso, no del color.
3. Bordes de 1 px y radios chicos; sombras casi invisibles o ninguna.
4. Mucho aire entre bloques y una sola tinta de acento, con moderación.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
