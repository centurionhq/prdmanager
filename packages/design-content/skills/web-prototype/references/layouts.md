# Layouts

Paste a skeleton into the seed and fill it. Every class used here is defined in the seed.

## Filters

Only when the request asks to filter or search. One row above what it filters; it wraps on a narrow screen.

```html
<form class="filters" aria-label="Filtros"><label>[Campo]<select><option>[Todos]</option></select></label><label>[Buscar]<input type="search" name="buscar"></label><button class="button" type="button">[Quitar filtros]</button></form>
```

## List with actions

The main records of a screen, as wide as the content.

```html
<section><h2>[Nombre de la lista]</h2>
<table><thead><tr><th>[Columna]</th><th>[Columna]</th></tr></thead>
<tbody><tr><td>[Valor]</td><td>[Valor]</td></tr></tbody></table></section>
```

## Detail with side panel

One record and what surrounds it.

```html
<section class="split">
  <article class="card"><h2>[Registro]</h2><p>[Descripción]</p></article>
  <aside class="card"><h3>[Datos]</h3><p class="muted">[Dato]</p></aside>
</section>
```

## Form

Creating or editing.

```html
<section><h2>[Qué se crea]</h2>
<form><label>[Campo]<input type="text" name="campo"></label>
<button class="button primary" type="button">[Guardar qué]</button></form></section>
```

## Empty state

Nothing yet.

```html
<section class="card"><h2>[Qué va a haber acá]</h2><p class="muted">[Por qué está vacío]</p><a class="button primary" href="#inicio">[Primera acción]</a></section>
```

## Top bar

Only when the request asks for navigation or for several screens. Before `main`.

```html
<header class="topbar"><strong>[Producto]</strong><nav aria-label="Principal"><a href="#inicio">[Sección]</a></nav></header>
```
