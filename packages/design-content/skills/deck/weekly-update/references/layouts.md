# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Portada

De qué se trata y quién presenta.

```html
<section class="slide" id="portada"><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```

## Hecho y próximo

Dos columnas.

```html
<section class="slide" id="avance"><h2>[Qué avanzó]</h2><div class="cols"><div class="card"><h3>Hecho</h3><ul><li>[Entrega]</li></ul></div><div class="card"><h3>Próximo</h3><ul><li>[Entrega]</li></ul></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```

## Bloqueos

Lo que se necesita.

```html
<section class="slide" id="bloqueos"><h2>[Qué necesitamos]</h2><ul><li>[Bloqueo]: [quién]</li></ul><aside class="notes">[Lo que dice el orador]</aside></section>
```

