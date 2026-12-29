# Rosa de medianoche

Adaptado de `design-templates/html-ppt-zhangzara-pink-script` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Moda, marcas personales, productos de lujo, noche.

## Rasgos

- Negro casi absoluto, un solo rosa intenso y papel perla.
- Serif afilada en titulares, con una palabra en itálica rosa.
- Muy poca densidad y mucha restricción; filetes de 1 px.

## Tokens

```css
:root {
  --bg: #060507;
  --surface: #141016;
  --fg: #f5edf1;
  --muted: #a9959f;
  --border: #464146;
  --accent: #ed3d8c;
  --accent-contrast: #111111;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.slide h1 { font-size: clamp(2rem, 8vw, 6rem); line-height: 1; font-weight: 400; }
.slide em { color: var(--accent); font-style: italic; }
.rule { border-top: 1px solid var(--border); padding-top: var(--space-4); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título con <em>una palabra</em>]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="lista"><h2>[Una afirmación]</h2><div class="rule"><p><strong>[Ítem 1]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 2]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 3]</strong> — [detalle]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
