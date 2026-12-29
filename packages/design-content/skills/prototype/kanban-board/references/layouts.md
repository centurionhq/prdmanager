# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Columnas

Una sección por estado.

```html
<div style="display:grid;gap:var(--space-4);grid-template-columns:repeat(auto-fit,minmax(14rem,1fr))"><section><h2>[Estado] <span class="muted">[cantidad]</span></h2><article class="card"><h3>[Tarea]</h3><p class="muted">[Responsable] · [Fecha]</p></article></section></div>
```

## Objetivo con avance

Con el número escrito además de la barra.

```html
<article class="card"><h3>[Objetivo]</h3><p>[Avance] de [meta]</p><progress value="0" max="100">[Avance]</progress></article>
```

