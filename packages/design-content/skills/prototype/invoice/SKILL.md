---
name: Factura o presupuesto
when: Un comprobante imprimible con renglones y totales
kinds: document
origin: adapted
status: ready
---

# Factura o presupuesto

Un comprobante de una página, pensado para imprimirse. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Pon emisor, destinatario, número y fechas arriba.
3. Los renglones van en una tabla; los importes, alineados a la derecha.
4. Calcula los totales a partir de los renglones y revísalos.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
