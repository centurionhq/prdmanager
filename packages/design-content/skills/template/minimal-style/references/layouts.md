# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Bloque

La unidad que repite el estilo.

```html
<section class="card"><p class="label">[Antetítulo]</p><h2>[Título]</h2><p>[Texto]</p></section>
```

## Lista con reglas

Separada por líneas.

```html
<dl style="border-top:1px solid var(--border)"><dt>[Término]</dt><dd class="muted">[Detalle]</dd></dl>
```

