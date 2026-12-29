# Paspartú

Adaptado de `design-templates/html-ppt-zhangzara-mat` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Arquitectura, interiorismo, cerámica, oficios.

## Rasgos

- Verde salvia oscuro, papel hueso y naranja quemado, con un tono madera de base.
- Cada contenido va montado en un paspartú: margen ancho y filete interior.
- Epígrafes en monoespaciada.

## Tokens

```css
:root {
  --bg: #232e26;
  --surface: #2e3d30;
  --fg: #f0e8d2;
  --muted: #a9a98f;
  --border: #596354;
  --accent: #c07030;
  --accent-contrast: #111111;
  --font-display: system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
  --block-1: #c9a074;
  --block-ink: #000000;
}
```

## Composición

```css
.slide { border: 0.75rem solid var(--block-1, var(--border)); outline: 1px solid var(--border); outline-offset: -1.75rem; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.panel { border: 1px solid var(--border); border-radius: var(--radius); padding: var(--space-4); }
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
.slide h1 { font-size: clamp(2rem, 8vw, 5.5rem); line-height: 1; }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="tres"><h2>[Una afirmación]</h2><div class="three"><div class="panel"><p class="label">01</p><h3>[Punto 1]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">02</p><h3>[Punto 2]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">03</p><h3>[Punto 3]</h3><p class="muted">[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
