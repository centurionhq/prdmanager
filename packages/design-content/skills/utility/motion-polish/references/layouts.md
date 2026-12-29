# Composiciones

Pega un esqueleto en la semilla y complétalo. Las clases usadas están definidas en la semilla; lo que falte se define en su `<style>` con tokens.

## Entrada

Aparición breve.

```html
<style>.entra{animation:entra 200ms cubic-bezier(.23,1,.32,1) both}@keyframes entra{from{opacity:0;transform:translateY(.5rem)}}@media (prefers-reduced-motion:reduce){.entra{animation:none}}</style><div class="card entra">[Contenido]</div>
```

## Respuesta al apretar

El control acusa el toque.

```html
<style>.presiona{transition:transform 120ms ease-out}.presiona:active{transform:scale(.97)}</style><button type="button" class="button presiona">[Acción]</button>
```

