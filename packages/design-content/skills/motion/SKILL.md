---
name: Animación que cuenta un cambio
when: Animar un proceso, un antes y después o una cifra con CSS y SVG
kinds: web_prototype, graphic
status: ready
---

# Animación con CSS y SVG

Una animación es un diseño que se mueve solo: una idea, en una pantalla, de 30 segundos como mucho. Sin scripts.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Escribe el guion antes que el código: qué se ve al empezar, qué cambia y qué queda al final, con los segundos de cada paso.
3. Usa `@keyframes` en CSS, o `animate`, `animateTransform`, `animateMotion` y `set` dentro de un SVG. Sólo cambian pintura, posición o tamaño: nunca enlaces, estilos ni nombres (se quitan al mostrarlo).
4. Declara la duración en segundos y deja el estado final legible. Si debe repetirse, que se entienda desde cualquier cuadro.
5. Deja que quien mira la pause: la vista previa tiene reproducir, pausar y reiniciar. No dibujes controles propios.
6. Con `prefers-reduced-motion` muestra el estado final, sin movimiento.
7. Las cifras salen del pedido o del documento. Si falta una, escribe "[dato pendiente]".

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas.
