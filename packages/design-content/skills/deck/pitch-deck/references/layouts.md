# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Portada

De qué se trata y quién presenta.

```html
<section class="slide" id="portada"><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```

## Una cifra

Sólo con fuente.

```html
<section class="slide" id="cifra"><h2>[Qué muestra]</h2><p class="figure">[Cifra]</p><p class="muted">[Fuente]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```

## El pedido

Qué se pide y para qué.

```html
<section class="slide" id="pedido"><h2>[Qué pedimos]</h2><ul><li>[Monto o decisión]</li><li>[Para qué]</li></ul><aside class="notes">[Lo que dice el orador]</aside></section>
```

