# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Ingreso

Un formulario corto y centrado.

```html
<section id="ingreso" class="card"><h1>[Ingresá a Producto]</h1><form><label>Correo<input type="email" autocomplete="email"></label><label>Contraseña<input type="password" autocomplete="current-password"></label><a class="button" href="#cargando">Ingresar</a></form><a href="#recuperar">Olvidé mi contraseña</a></section>
```

## Error

El mensaje dice qué hacer y no revela si la cuenta existe.

```html
<section id="error" class="card"><p role="alert">No pudimos ingresar. Revisá el correo y la contraseña.</p></section>
```

