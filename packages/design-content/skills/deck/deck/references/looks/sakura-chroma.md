# Casete japonés

Adaptado de `design-templates/html-ppt-zhangzara-sakura-chroma` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Hardware indie, calendarios de lanzamientos, sellos musicales.

## Rasgos

- Envase de casete de época: crema, tinta marrón y seis primarios planos.
- Cinta diagonal de colores en una esquina; fichas técnicas con casillas.
- Titulares condensados negros en rojo o marrón.

## Tokens

```css
:root {
  --bg: #f1e6cb;
  --surface: #f1e6cb;
  --fg: #3a2516;
  --muted: #6b5445;
  --border: #c9bca3;
  --accent: #e5392a;
  --accent-contrast: #000000;
  --font-display: "Arial Narrow", "Roboto Condensed", Impact, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
  --block-1: #f09131;
  --block-2: #f0bc2a;
  --block-3: #3d9f47;
  --block-ink: #000000;
}
```

## Composición

```css
.slide h1 { font-size: clamp(2.5rem, 10vw, 6.5rem); line-height: 1; text-transform: uppercase; letter-spacing: 0.01em; color: var(--accent); }
.ribbon { height: 1.25rem; background: linear-gradient(90deg, var(--accent) 0 25%, var(--block-1, var(--fg)) 25% 50%, var(--block-2, var(--border)) 50% 75%, var(--block-3, var(--muted)) 75%); transform: skewX(-24deg); }
.spec { border-bottom: 1px solid var(--fg); padding: var(--space-2) 0; font-family: var(--font-mono); }
h2 { text-transform: uppercase; letter-spacing: 0.1em; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><div class="ribbon" aria-hidden="true"></div><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="ficha"><h2>[Ficha]</h2><p class="spec">□ [Dato]: [valor]</p><p class="spec">□ [Dato]: [valor]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```
