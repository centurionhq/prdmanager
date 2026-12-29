# Bienal amarilla

Adaptado de `design-templates/html-ppt-zhangzara-biennale-yellow` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Muestras, programas anuales, conferencias culturales.

## Rasgos

- Pergamino cálido, tinta índigo y un amarillo solar que entra como resplandor desde una esquina.
- Titulares serif enormes; datos y fechas en monoespaciada pequeña.
- Filetes de 1 px; nada de cajas.

## Tokens

```css
:root {
  --bg: #e9e5db;
  --surface: #f3f0e8;
  --fg: #1b2566;
  --muted: #5a608a;
  --border: #c3c3cb;
  --accent: #f1ee2e;
  --accent-contrast: #111111;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.slide { background-image: radial-gradient(circle at 92% 8%, var(--accent), transparent 38%); }
.slide h1 { font-size: clamp(2rem, 8vw, 5.5rem); line-height: 1; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.rule { border-top: 1px solid var(--border); padding-top: var(--space-4); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="lista"><h2>[Una afirmación]</h2><div class="rule"><p><strong>[Ítem 1]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 2]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 3]</strong> — [detalle]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
