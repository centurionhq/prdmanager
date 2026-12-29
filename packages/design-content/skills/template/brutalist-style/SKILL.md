---
name: Estilo de ficha técnica
when: Una interfaz cruda, de grilla dura y contraste alto
kinds: web_prototype, landing
origin: adapted
status: ready
---

# Estilo de ficha técnica

Grilla visible, titulares enormes, datos en monoespaciada y esquinas rectas. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Titulares muy grandes contra texto muy chico, en `--font-display` y `--font-mono`.
3. Grilla con líneas visibles y radio cero.
4. El acento se usa como señal, en un solo lugar.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
