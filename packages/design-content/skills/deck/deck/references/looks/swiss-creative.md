# Suizo creativo

Adaptado de `skills/swiss-creative-mode-template` (Apache-2.0, ver NOTICE). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Presentaciones de diseño con contraste editorial.

## Rasgos

- Rejilla suiza en hueso y negro con un bloque de color fuerte por diapositiva.
- Titulares enormes alineados a la izquierda, numeración grande.
- Alterna diapositivas claras y negras.

## Tokens

```css
:root {
  --bg: #efece4;
  --surface: #efece4;
  --fg: #111111;
  --muted: #55524b;
  --border: #bebcb6;
  --accent: #111111;
  --accent-contrast: #ffffff;
  --font-display: system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.slide h1 { font-size: clamp(2.25rem, 9vw, 6.5rem); line-height: 1; letter-spacing: -0.03em; }
.slide.night { background: var(--fg); color: var(--bg); }
.slide.night .muted, .slide.night .label { color: inherit; }
.slide .index { font-size: clamp(3rem, 12vw, 8rem); font-weight: 800; line-height: 0.9; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.rule { border-top: 1px solid var(--border); padding-top: var(--space-4); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide night" id="capitulo"><p class="index">01</p><h2>[Nombre del capítulo]</h2><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="lista"><h2>[Una afirmación]</h2><div class="rule"><p><strong>[Ítem 1]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 2]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 3]</strong> — [detalle]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
