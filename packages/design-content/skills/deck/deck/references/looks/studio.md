# Estudio eléctrico

Adaptado de `design-templates/html-ppt-zhangzara-studio` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Estudios creativos, marcas urbanas, portfolios.

## Rasgos

- Negro y un amarillo eléctrico que es texto y acento a la vez.
- Se invierte a fondo amarillo para respirar.
- Grotesca de transmisión en mayúscula, contraste máximo.

## Tokens

```css
:root {
  --bg: #1c1c1c;
  --surface: #242422;
  --fg: #f5d200;
  --muted: #c4aa10;
  --border: #524a1b;
  --accent: #f5d200;
  --accent-contrast: #111111;
  --font-display: "Arial Narrow", "Roboto Condensed", Impact, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.slide h1 { font-size: clamp(2.5rem, 10vw, 7rem); line-height: 1; text-transform: uppercase; letter-spacing: 0.01em; }
.slide.flip { background: var(--accent); color: var(--accent-contrast); }
.slide.flip .muted, .slide.flip .label { color: inherit; }
h2 { text-transform: uppercase; letter-spacing: 0.1em; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.rule { border-top: 1px solid var(--border); padding-top: var(--space-4); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide flip" id="invertida"><p class="label">[Sección]</p><h2>[Una afirmación]</h2><p>[Apoyo]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="lista"><h2>[Una afirmación]</h2><div class="rule"><p><strong>[Ítem 1]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 2]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 3]</strong> — [detalle]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
