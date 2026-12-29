# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Portada

De qué se trata y quién presenta.

```html
<section class="slide" id="portada"><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```

## Antes y ahora

Comparación.

```html
<section class="slide" id="antes"><h2>[Qué cambia]</h2><div class="cols"><div class="card"><h3>Antes</h3><p>[Cómo era]</p></div><div class="card"><h3>Ahora</h3><p>[Cómo es]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```

## Disponibilidad

Cuándo y para quién.

```html
<section class="slide" id="cuando"><h2>[Desde cuándo]</h2><p>[Para quién]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```

