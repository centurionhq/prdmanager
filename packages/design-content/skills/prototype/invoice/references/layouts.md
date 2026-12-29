# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Partes

Quién emite y a quién.

```html
<header><h1>[Factura o presupuesto] [número]</h1><p>[Emisor]</p><p>[Destinatario]</p><p class="muted">Emisión [fecha] · Vence [fecha]</p></header>
```

## Renglones

Con subtotal, impuestos y total.

```html
<table><thead><tr><th>Concepto</th><th>Cantidad</th><th>Precio</th><th>Importe</th></tr></thead><tbody><tr><td>[Concepto]</td><td>[n]</td><td>[precio]</td><td>[importe]</td></tr></tbody><tfoot><tr><th colspan="3" scope="row">Total</th><td>[total]</td></tr></tfoot></table>
```

