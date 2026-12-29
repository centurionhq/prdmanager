# Marco de bloques

Adaptado de `design-templates/html-ppt-zhangzara-block-frame` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Lanzamientos indie, revisiones creativas, rediseños.

## Rasgos

- Bloques planos pastel neón (rosa, celeste, verde, dorado) enmarcados en negro grueso.
- Todo borde es de 3 o 4 px; sombras sólidas, nunca difusas.
- Titulares pesados y en mayúscula.

## Tokens

```css
:root {
  --bg: #fffdf5;
  --surface: #fffdf5;
  --fg: #111111;
  --muted: #4a4a4a;
  --border: #cbc9c3;
  --accent: #fe90e8;
  --accent-contrast: #111111;
  --font-display: system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
  --block-1: #fe90e8;
  --block-2: #c0f7fe;
  --block-3: #99e885;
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
.slide { border: 4px solid var(--fg); }
.blocks > * { border: 3px solid var(--fg); box-shadow: 0.375rem 0.375rem 0 var(--fg); }
h1, h2 { text-transform: uppercase; letter-spacing: 0.1em; font-weight: 800; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="bloques"><h2>[Una afirmación]</h2><div class="blocks"><div class="block-1"><p class="label">01</p><h3>[Punto 1]</h3><p>[Su apoyo]</p></div><div class="block-2"><p class="label">02</p><h3>[Punto 2]</h3><p>[Su apoyo]</p></div><div class="block-3"><p class="label">03</p><h3>[Punto 3]</h3><p>[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
