# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Portada

De qué se trata y quién presenta.

```html
<section class="slide" id="portada"><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```

## Código

Un fragmento.

```html
<section class="slide" id="codigo"><h2>[Qué hace]</h2><pre><code>[fragmento]</code></pre><aside class="notes">[Lo que dice el orador]</aside></section>
```

## Opciones

Con su costo.

```html
<section class="slide" id="opciones"><h2>[Qué se decidió]</h2><div class="cols"><div class="card"><h3>[Opción]</h3><p>[Costo y beneficio]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```

