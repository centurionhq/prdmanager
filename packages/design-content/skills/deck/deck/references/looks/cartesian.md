# Cartesiano

Adaptado de `design-templates/html-ppt-zhangzara-cartesian` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Tesis de inversión, documentos largos, galerías.

## Rasgos

- Solo neutros de piedra y hueso: ningún color saturado.
- El contraste sale del tono y de la tipografía; filetes de 1 px.
- Mucho margen y pocas palabras, como un ensayo de domingo.

## Tokens

```css
:root {
  --bg: #ede8e0;
  --surface: #e2dbd1;
  --fg: #1a1a1a;
  --muted: #5a5a5a;
  --border: #b6b1a9;
  --accent: #8a8178;
  --accent-contrast: #111111;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.slide { padding: clamp(1.5rem, 8vw, 7rem); }
.slide h1, .slide h2 { font-weight: 400; }
.rule { border-top: 1px solid var(--border); padding-top: var(--space-4); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.slide .quote { font-family: var(--font-display); font-style: italic; font-size: clamp(1.25rem, 3vw, 2.25rem); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="cita"><p class="quote">«[Cita con fuente]»</p><p class="label">[Quién la dijo]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```
