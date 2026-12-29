# Sábana de diario

Adaptado de `design-templates/html-ppt-zhangzara-broadside` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Titulares, charlas de diseño, propuestas culturales.

## Rasgos

- Negro de tinta de diario, texto crema y un naranja fuego sólo en el titular.
- Titulares condensados en mayúscula; epígrafes en monoespaciada.
- Filetes horizontales de 1 px separan como columnas de periódico.

## Tokens

```css
:root {
  --bg: #111111;
  --surface: #1a1a18;
  --fg: #f0ece5;
  --muted: #888880;
  --border: #494845;
  --accent: #e85d26;
  --accent-contrast: #111111;
  --font-display: "Arial Narrow", "Roboto Condensed", Impact, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 2px;
}
```

## Composición

```css
.slide h1 { font-size: clamp(2.25rem, 10vw, 7rem); line-height: 1; text-transform: uppercase; letter-spacing: 0.01em; }
.slide h1, .slide h2 { color: var(--accent); }
h2 { text-transform: uppercase; letter-spacing: 0.1em; }
.rule { border-top: 1px solid var(--border); padding-top: var(--space-4); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="lista"><h2>[Una afirmación]</h2><div class="rule"><p><strong>[Ítem 1]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 2]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 3]</strong> — [detalle]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
