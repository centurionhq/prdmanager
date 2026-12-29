# Vitela

Adaptado de `design-templates/html-ppt-zhangzara-vellum` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Investigación, papers, informes académicos.

## Rasgos

- Azul pervinca profundo, serif itálica amarilla cálida y un verde azulado sólo en las comillas.
- Un único esquema en todo el mazo, sin diapositivas invertidas.
- Atribuciones en monoespaciada de máquina de escribir.

## Tokens

```css
:root {
  --bg: #2a3870;
  --surface: #343f80;
  --fg: #e8d85c;
  --muted: #d0d4ee;
  --border: #5b67a8;
  --accent: #e8d85c;
  --accent-contrast: #111111;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.slide h1, .slide h2, .quote { font-style: italic; font-weight: 400; }
.slide .quote { font-family: var(--font-display); font-size: clamp(1.25rem, 3.5vw, 2.5rem); }
.quote::first-letter { color: var(--block-1, var(--accent)); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.rule { border-top: 1px solid var(--border); padding-top: var(--space-4); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="cita"><p class="quote">«[Cita con fuente]»</p><p class="label">[Quién la dijo]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```
