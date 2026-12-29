# Alfiler y papel

Adaptado de `design-templates/html-ppt-zhangzara-pin-and-paper` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Hallazgos cualitativos, reflexiones, talleres.

## Rasgos

- Papel amarillo y crema con tinta azul y rojo óxido.
- Notas sujetas con un alfiler de gancho dibujado en SVG.
- Titulares manuscritos; anotaciones al margen como en un cuaderno.

## Tokens

```css
:root {
  --bg: #efe56a;
  --surface: #f8f1d6;
  --fg: #1f3a8a;
  --muted: #4a5a94;
  --border: #c8c9c5;
  --accent: #c2342b;
  --accent-contrast: #ffffff;
  --font-display: "Segoe Print", "Bradley Hand", cursive;
  --font-body: system-ui, sans-serif;
  --radius: 2px;
}
```

## Composición

```css
.slide h1, .slide h2 { font-weight: 600; }
.pin { width: 5rem; height: 1.5rem; fill: none; stroke: var(--fg); stroke-width: 2; }
.panel { border: 1px dashed var(--fg); padding: var(--space-4); transform: rotate(-1deg); }
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><svg class="pin" viewBox="0 0 80 24" aria-hidden="true"><path d="M6 12 H66 M6 12 a6 6 0 1 1 8 -6 L66 6 a9 9 0 1 1 0 12"/></svg><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="tres"><h2>[Una afirmación]</h2><div class="three"><div class="panel"><p class="label">01</p><h3>[Punto 1]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">02</p><h3>[Punto 2]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">03</p><h3>[Punto 3]</h3><p class="muted">[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
