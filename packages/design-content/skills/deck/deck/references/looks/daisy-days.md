# Días de margaritas

Adaptado de `design-templates/html-ppt-zhangzara-daisy-days` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Educación, familias, bienestar, talleres.

## Rasgos

- Crema cálida con arcoíris pastel y contornos negros de 3 px.
- Sombras sólidas de 6 px y esquinas muy redondas.
- Margaritas y estrellas dibujadas en SVG como acento, nunca como emoji.

## Tokens

```css
:root {
  --bg: #f5f0e6;
  --surface: #fffaf0;
  --fg: #2d2d2d;
  --muted: #5e5a55;
  --border: #d1cdc5;
  --accent: #f8635f;
  --accent-contrast: #111111;
  --font-display: ui-rounded, "Arial Rounded MT Bold", system-ui, sans-serif;
  --font-body: ui-rounded, "Arial Rounded MT Bold", system-ui, sans-serif;
  --radius: 2rem;
  --block-1: #7ecdc0;
  --block-2: #f7c8d4;
  --block-3: #fde68a;
  --block-ink: #000000;
}
```

## Composición

```css
.block-1 { background: var(--block-1, var(--bg)); color: var(--block-ink, var(--fg)); }
.block-2 { background: var(--block-2, var(--bg)); color: var(--block-ink, var(--fg)); }
.block-3 { background: var(--block-3, var(--bg)); color: var(--block-ink, var(--fg)); }
.blocks { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
.blocks > * { padding: var(--space-4); border-radius: var(--radius); }
.blocks .muted, .blocks .label { color: inherit; }
.blocks > * { border: 3px solid var(--fg); box-shadow: 0.375rem 0.375rem 0 var(--fg); }
.daisy { width: 3.5rem; height: 3.5rem; fill: var(--accent); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><svg class="daisy" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="8" r="7"/><circle cx="32" cy="20" r="7"/><circle cx="20" cy="32" r="7"/><circle cx="8" cy="20" r="7"/><circle cx="20" cy="20" r="6"/></svg><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="bloques"><h2>[Una afirmación]</h2><div class="blocks"><div class="block-1"><p class="label">01</p><h3>[Punto 1]</h3><p>[Su apoyo]</p></div><div class="block-2"><p class="label">02</p><h3>[Punto 2]</h3><p>[Su apoyo]</p></div><div class="block-3"><p class="label">03</p><h3>[Punto 3]</h3><p>[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
