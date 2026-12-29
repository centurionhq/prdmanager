---
name: Movimiento con criterio
when: Animar una pantalla o revisar sus animaciones
kinds: web_prototype, landing, mobile_app
origin: adapted
status: ready
---

# Movimiento con criterio

Movimiento en CSS que explica un cambio, sin scripts. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Decide primero si algo debe moverse: lo que se usa a cada rato, no.
3. Entradas y salidas con `ease-out`; menos de 300 ms en interfaz.
4. Anima `transform` y `opacity`; respeta `prefers-reduced-motion` dejando el estado final visible.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
