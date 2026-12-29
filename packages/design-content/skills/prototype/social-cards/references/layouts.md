# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Tarjeta

Proporción fija con un titular.

```html
<article class="card" style="aspect-ratio:1;display:grid;align-content:end"><p class="label">1 / 3</p><h2>[Titular corto]</h2></article>
```

## Serie

Tarjetas en fila que se apilan.

```html
<div style="display:grid;gap:var(--space-4);grid-template-columns:repeat(auto-fit,minmax(16rem,1fr))"><article class="card" style="aspect-ratio:1"><h2>[Titular]</h2></article></div>
```

