# Coral

Adaptado de `design-templates/html-ppt-zhangzara-coral` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Moda, gastronomía, agencias, manifiestos cálidos.

## Rasgos

- Lienzo casi negro, papel crema para el contenido y un coral que lleva toda la personalidad.
- Titulares condensados, altísimos y en mayúscula.
- Alterna una diapositiva coral a sangre con las de crema.

## Tokens

```css
:root {
  --bg: #e8e0d4;
  --surface: #f5f0e8;
  --fg: #1a1a1a;
  --muted: #616161;
  --border: #c5c1bb;
  --accent: #e85d5d;
  --accent-contrast: #111111;
  --font-display: "Arial Narrow", "Roboto Condensed", Impact, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.slide h1 { font-size: clamp(2.5rem, 11vw, 7.5rem); line-height: 1; text-transform: uppercase; letter-spacing: 0.01em; }
.slide.full { background: var(--accent); color: var(--accent-contrast); }
.slide.full .muted, .slide.full .label { color: inherit; }
h2 { text-transform: uppercase; letter-spacing: 0.1em; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.panel { border: 1px solid var(--border); border-radius: var(--radius); padding: var(--space-4); }
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide full" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="tres"><h2>[Una afirmación]</h2><div class="three"><div class="panel"><p class="label">01</p><h3>[Punto 1]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">02</p><h3>[Punto 2]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">03</p><h3>[Punto 3]</h3><p class="muted">[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
