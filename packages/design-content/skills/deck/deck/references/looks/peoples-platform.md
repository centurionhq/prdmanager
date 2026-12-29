# Plataforma popular

Adaptado de `design-templates/html-ppt-zhangzara-peoples-platform` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Campañas cívicas, manifiestos, comunidad.

## Rasgos

- Póster político: cobalto, naranja señal y rojo sobre crema.
- Marcos de 6 px y sombra sólida roja; tipografía slab enorme en mayúscula.
- Un garabato a mano (fuente manuscrita) para la consigna.

## Tokens

```css
:root {
  --bg: #f4e9d6;
  --surface: #f4e9d6;
  --fg: #0e0e14;
  --muted: #4a4650;
  --border: #c1b9ab;
  --accent: #2c2cdc;
  --accent-contrast: #ffffff;
  --font-display: Rockwell, "Roboto Slab", serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
  --block-1: #f2a03a;
  --block-2: #f4837a;
  --block-3: #a9a9f5;
  --block-ink: #000000;
}
```

## Composición

```css
.block-1 { background: var(--block-1, var(--bg)); color: var(--block-ink, var(--fg)); }
.block-2 { background: var(--block-2, var(--bg)); color: var(--block-ink, var(--fg)); }
.block-3 { background: var(--block-3, var(--bg)); color: var(--block-ink, var(--fg)); }
.blocks { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
.blocks > * { padding: var(--space-4); border-radius: var(--radius); }
.blocks .muted, .blocks .label { color: inherit; }
.blocks > * { border: 6px solid var(--fg); }
.slide { border: 6px solid var(--accent); }
.slide .shout { font-family: "Segoe Print", "Bradley Hand", cursive; font-size: clamp(1.25rem, 3vw, 2rem); transform: rotate(-2deg); justify-self: start; }
h1, h2 { text-transform: uppercase; letter-spacing: 0.1em; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><p class="shout">[Consigna]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="bloques"><h2>[Una afirmación]</h2><div class="blocks"><div class="block-1"><p class="label">01</p><h3>[Punto 1]</h3><p>[Su apoyo]</p></div><div class="block-2"><p class="label">02</p><h3>[Punto 2]</h3><p>[Su apoyo]</p></div><div class="block-3"><p class="label">03</p><h3>[Punto 3]</h3><p>[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
