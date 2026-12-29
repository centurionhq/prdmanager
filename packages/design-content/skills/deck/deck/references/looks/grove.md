# Arboleda

Adaptado de `design-templates/html-ppt-zhangzara-grove` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Sostenibilidad, naturaleza, gastronomía, artes.

## Rasgos

- Verde bosque profundo, texto hueso y un único acento óxido.
- Alterna con diapositivas crema para respirar.
- Serif clásica en titulares; filetes de 1 px.

## Tokens

```css
:root {
  --bg: #192b1b;
  --surface: #1e3221;
  --fg: #d4cfbf;
  --muted: #8fa08c;
  --border: #465544;
  --accent: #c8524a;
  --accent-contrast: #000000;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.slide.paper { background: var(--fg); color: var(--bg); }
.slide.paper .muted, .slide.paper .label { color: inherit; }
.slide h1, .slide h2 { font-weight: 400; }
.rule { border-top: 1px solid var(--border); padding-top: var(--space-4); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="lista"><h2>[Una afirmación]</h2><div class="rule"><p><strong>[Ítem 1]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 2]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 3]</strong> — [detalle]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide paper" id="cita"><p>«[Cita con fuente]»</p><p class="label">[Quién]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```
