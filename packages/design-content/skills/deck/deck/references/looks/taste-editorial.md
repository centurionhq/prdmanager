# Editorial minimalista

Adaptado de `design-templates/html-ppt-taste-editorial` (Apache-2.0; destilado de Leonxlnx/taste-skill, MIT, Copyright (c) 2026 Leonxlnx). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Estrategia, lanzamientos sobrios, reportes de diseño.

## Rasgos

- Crema cálida, serif de display con grotesca de cuerpo y filetes de un pelo.
- Macroespacio generoso y un solo acento.
- Metadatos en monoespaciada.

## Tokens

```css
:root {
  --bg: #fbfbfa;
  --surface: #ffffff;
  --fg: #1a1a19;
  --muted: #66645f;
  --border: #cdcdcc;
  --accent: #346538;
  --accent-contrast: #ffffff;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 8px;
}
```

## Composición

```css
.slide { padding: clamp(1.5rem, 7vw, 6rem); align-content: space-between; }
.slide h1 { font-size: clamp(2rem, 7vw, 5rem); line-height: 1; font-weight: 400; letter-spacing: -0.02em; }
.rule { border-top: 1px solid var(--border); padding-top: var(--space-4); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="lista"><h2>[Una afirmación]</h2><div class="rule"><p><strong>[Ítem 1]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 2]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 3]</strong> — [detalle]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
