# Layouts

Paste a skeleton into the seed and fill it. Every class used here is defined in the seed.

## Stat tiles

Up to four figures, each with its unit and period.

```html
<div class="card"><p class="label">[Indicador]</p><p class="figure">[dato pendiente]</p><p class="muted">[Unidad y período]</p></div>
```

## Filters

Only when the request asks to filter or search. One row above what it filters; it wraps on a narrow screen.

```html
<form class="filters" aria-label="Filtros"><label>[Campo]<select><option>[Todos]</option></select></label><label>[Buscar]<input type="search" name="buscar"></label><button class="button" type="button">[Quitar filtros]</button></form>
```

## Table

The records behind the figures. A direct child of `main`, as wide as it, with nothing beside it.

```html
<section class="table-wrap"><h2>[Registros]</h2><table><thead><tr><th>[Columna]</th><th class="number">[Cantidad]</th></tr></thead><tbody><tr><td>[Valor]</td><td class="number">[dato pendiente]</td></tr></tbody></table></section>
```

## Bar comparison

A few categories. Each bar is labelled with its value.

```html
<section class="card bars"><h2>[Comparación]</h2><div><span>[Categoría]</span><i style="width: 60%"></i><span>[dato pendiente]</span></div></section>
```
