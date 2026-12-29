---
name: Contrato de diseño
when: Fijar la dirección visual por escrito antes de diseñar
kinds: document
origin: adapted
status: ready
---

# Contrato de diseño

Un documento que deja escrito cómo tiene que verse algo, para que el siguiente diseño no adivine. Un archivo autocontenido con las nueve secciones: atmósfera, color, tipografía, espaciado y rejilla, composición, componentes, movimiento, voz y marca, y anti-patrones.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Según lo que traiga el pedido, lee también:

- Un pedido corto o vago: `references/guides/brief.md`.
- Referencias («algo como esto»): `references/guides/reference-contract.md`.
- Un sistema para que lo siga otro agente: `references/guides/semantic-system.md`.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Marca cada decisión como dicha, observada o inferida.
3. Los colores propuestos que no son del design system van como texto con su hex, no como estilos.
4. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas.
