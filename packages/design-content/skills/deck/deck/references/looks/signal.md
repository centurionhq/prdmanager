# Señal

Adaptado de `design-templates/html-ppt-zhangzara-signal` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Directorio, inversores, consultoría, legales.

## Rasgos

- Azul marino profundo, papel hueso y un dorado apagado.
- Institucional y denso: tablas, filetes finos y un filo dorado de 3 px en el título.
- Sin color decorativo.

## Tokens

```css
:root {
  --bg: #1c2644;
  --surface: #232f55;
  --fg: #e2dcd0;
  --muted: #9aa0b4;
  --border: #4d5570;
  --accent: #c8a870;
  --accent-contrast: #111111;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 2px;
}
```

## Composición

```css
.slide h2 { border-bottom: 3px solid var(--accent); padding-bottom: var(--space-3); justify-self: start; }
.slide.paper { background: var(--fg); color: var(--bg); }
.slide.paper .muted { color: inherit; }
.rule { border-top: 1px solid var(--border); padding-top: var(--space-4); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="lista"><h2>[Una afirmación]</h2><div class="rule"><p><strong>[Ítem 1]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 2]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 3]</strong> — [detalle]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
