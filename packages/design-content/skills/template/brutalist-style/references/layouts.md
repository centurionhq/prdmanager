# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Bloque

La unidad que repite el estilo.

```html
<section class="card"><p class="label">[Antetítulo]</p><h2>[Título]</h2><p>[Texto]</p></section>
```

## Grilla con líneas

Celdas separadas por filetes.

```html
<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(12rem,1fr));gap:1px;background:var(--fg);border:1px solid var(--fg)"><div style="background:var(--bg);padding:var(--space-4)"><p class="label">[Campo]</p><p>[Valor]</p></div></div>
```

