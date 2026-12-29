# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Bloque

La unidad que repite el estilo.

```html
<section class="card"><p class="label">[Antetítulo]</p><h2>[Título]</h2><p>[Texto]</p></section>
```

## Capa doble

Contenedor y contenido concéntricos.

```html
<div style="padding:var(--space-2);border:1px solid var(--border);border-radius:calc(var(--radius)*4)"><div class="card" style="border-radius:calc(var(--radius)*3)">[Contenido]</div></div>
```

