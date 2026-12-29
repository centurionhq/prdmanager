# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Planes

Tarjetas en fila que se apilan en el móvil.

```html
<section class="split"><article class="card"><h3>[Plan]</h3><p>[Precio] por [período]</p><ul><li>[Incluye]</li></ul><a class="button" href="#alta">[Elegir plan]</a></article></section>
```

## Comparativa

Funciones por plan, con texto y no sólo marcas.

```html
<table><thead><tr><th>Función</th><th>[Plan]</th></tr></thead><tbody><tr><th scope="row">[Función]</th><td>Incluido</td></tr></tbody></table>
```

## Preguntas

Objeciones respondidas.

```html
<details><summary>[Pregunta]</summary><p>[Respuesta]</p></details>
```

