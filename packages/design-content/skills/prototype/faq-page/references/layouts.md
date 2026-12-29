# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Categoría

Un grupo de preguntas.

```html
<section id="cuenta"><h2>[Categoría]</h2><details open><summary>[Pregunta]</summary><p>[Respuesta]</p></details></section>
```

## Saltar a un tema

Enlaces a las categorías.

```html
<nav aria-label="Temas"><a href="#cuenta">[Categoría]</a></nav>
```

