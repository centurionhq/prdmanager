# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Portada con campo

Promesa y acción juntas.

```html
<section class="hero"><h1>[Promesa]</h1><p>[Para quién y cuándo]</p><form><label>Correo<input type="email" autocomplete="email"></label><a class="button" href="#listo">Anotarme</a></form></section>
```

## Confirmación

Qué pasa después.

```html
<section id="listo" class="card"><h2>Quedaste en la lista</h2><p>[Qué va a pasar y cuándo]</p></section>
```

