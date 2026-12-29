# Editorial tritono

Adaptado de `design-templates/html-ppt-zhangzara-editorial-tri-tone` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Moda, medios, dirección de arte.

## Rasgos

- Tres colores y ninguno más: rosa viejo, mostaza crema y borgoña, en bloques a sangre.
- Alterna el fondo completo de cada diapositiva entre los tres.
- Serif literaria en itálica junto a grotesca ancha.

## Tokens

```css
:root {
  --bg: #f2b6c6;
  --surface: #f2b6c6;
  --fg: #7a1f35;
  --muted: #7a1f35;
  --border: #d895a6;
  --accent: #7a1f35;
  --accent-contrast: #ffffff;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 28px;
  --block-1: #f2d86a;
  --block-ink: #000000;
}
```

## Composición

```css
.slide.wine { background: var(--accent); color: var(--accent-contrast); }
.slide.mustard { background: var(--block-1, var(--surface)); color: var(--fg); }
.slide.wine .muted, .slide.wine .label { color: inherit; }
.slide h2 { font-style: italic; }
.pill { display: inline-block; justify-self: start; border: 2px solid var(--fg); border-radius: 999px; padding: var(--space-1) var(--space-4); }
.slide h1 { font-size: clamp(2rem, 8vw, 5.5rem); line-height: 1; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.slide.wine .label { color: inherit; }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide wine" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><p class="pill">[Sección]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide mustard" id="doble"><h2>[Una afirmación]</h2><div class="cols"><p>[Texto]</p><p>[Texto]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
