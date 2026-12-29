---
name: Preguntas frecuentes
when: Responder dudas agrupadas por tema
kinds: web_prototype, document
origin: adapted
status: ready
---

# Preguntas frecuentes

Preguntas agrupadas por categoría que se abren sin scripts. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Agrupa las preguntas en tres o cuatro categorías del dominio del pedido.
3. Escribe cada pregunta con las palabras de quien pregunta.
4. Usa `<details><summary>` para abrir y cerrar; deja abierta la primera.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
