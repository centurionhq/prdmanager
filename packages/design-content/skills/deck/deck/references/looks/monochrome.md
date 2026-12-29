# Monocromo

Adaptado de `design-templates/html-ppt-zhangzara-monochrome` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Síntesis de investigación, informes, políticas.

## Rasgos

- Marfil y tinta negra, sin ningún color.
- Ritmo de libro contable: muchas líneas finas, columnas alineadas, números tabulares.
- Alta densidad legible: tablas y listas antes que tarjetas.

## Tokens

```css
:root {
  --bg: #fafadf;
  --surface: #f5f0e4;
  --fg: #1a1a16;
  --muted: #5e5e54;
  --border: #c5c1b7;
  --accent: #1a1a16;
  --accent-contrast: #ffffff;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 2px;
}
```

## Composición

```css
.slide { font-variant-numeric: tabular-nums; }
.rule { border-top: 1px solid var(--border); padding-top: var(--space-4); }
.slide h1, .slide h2 { font-weight: 400; border-bottom: 2px solid var(--fg); padding-bottom: var(--space-4); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="lista"><h2>[Una afirmación]</h2><div class="rule"><p><strong>[Ítem 1]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 2]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 3]</strong> — [detalle]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
