---
name: Ingreso y alta
when: Pantallas de acceso con sus estados de carga y error
kinds: web_prototype, mobile_app
origin: adapted
status: ready
---

# Ingreso y alta

El recorrido de acceso: ingresar, crear cuenta, recuperar y sus estados. Un archivo autocontenido. Varias pantallas son secciones con su `id`, enlazadas con `href="#id"`.

## Antes de escribir

Lee todas las páginas de `seed.html`, `references/layouts.md`, `references/checklist.md` y `craft/anti-generic.md` con `read_skill_file`. Hasta entonces no se puede escribir. Lee las otras referencias de oficio que apliquen.

## Cómo trabajar

1. Empieza el archivo del diseño desde `seed.html`. Reemplaza el bloque entre `tokens:start` y `tokens:end` por los tokens del design system activo.
2. Pregunta, si no está dicho, cómo se ingresa: correo y contraseña, teléfono o cuenta de la organización.
3. Dibuja como secciones enlazadas: ingreso, error, cargando, recuperar y confirmación.
4. Cada campo lleva etiqueta visible y `autocomplete`.
5. Repasa `references/checklist.md` y corrige todo P0 antes de entregar.

Un diseño no tiene scripts ni carga nada de afuera: sin fuentes web, imágenes remotas ni hojas de estilo externas. Dibuja lo que haga falta con CSS y SVG en línea.
