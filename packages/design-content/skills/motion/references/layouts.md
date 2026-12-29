# Composiciones

Pega un esqueleto en la semilla y complétalo.

## Barra que baja de un valor a otro

```html
<style>.baja{transform-origin:left;animation:baja 3s ease-out 1s both}@keyframes baja{from{transform:scaleX(1)}to{transform:scaleX(.2)}}@media (prefers-reduced-motion:reduce){.baja{animation:none;transform:scaleX(.2)}}</style><div class="card"><p class="label">[Antes] a [después]</p><svg viewBox="0 0 100 8" role="img" aria-label="[De qué valor a cuál]"><rect class="baja" width="100" height="8" fill="currentColor"></rect></svg></div>
```

## Pasos que aparecen en orden

```html
<style>.paso{animation:paso .6s ease-out both}.paso:nth-child(2){animation-delay:2s}.paso:nth-child(3){animation-delay:4s}@keyframes paso{from{opacity:0;transform:translateY(.5rem)}}@media (prefers-reduced-motion:reduce){.paso{animation:none}}</style><ol><li class="paso">[Primer paso]</li><li class="paso">[Segundo paso]</li><li class="paso">[Tercer paso]</li></ol>
```

## Un punto que recorre un camino

```html
<svg viewBox="0 0 100 20" role="img" aria-label="[Qué recorre qué]"><path d="M5 10 H95" fill="none" stroke="currentColor"></path><circle r="3" fill="currentColor"><animateMotion path="M5 10 H95" dur="6s" fill="freeze"></animateMotion></circle></svg>
```
