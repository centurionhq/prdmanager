# Cápsulas

Adaptado de `design-templates/html-ppt-zhangzara-capsule` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Marcas de estilo de vida, portfolios, belleza y bienestar.

## Rasgos

- Hueso cálido, estructura negra y cápsulas planas en coral, lima, lavanda y cielo.
- Todo es píldora: contenedores de radio completo y filete de 2 px.
- Titulares serif de alto contraste.

## Tokens

```css
:root {
  --bg: #f5f5f0;
  --surface: #f5f5f0;
  --fg: #1a1a1a;
  --muted: #555555;
  --border: #c5c5c1;
  --accent: #e85d4e;
  --accent-contrast: #111111;
  --font-display: "Bodoni 72", Didot, Georgia, serif;
  --font-body: system-ui, sans-serif;
  --radius: 2rem;
  --block-1: #c4d94e;
  --block-2: #c5b5e0;
  --block-3: #8bb4f7;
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
.blocks > * { border: 2px solid var(--fg); border-radius: 999px / 3rem; padding: var(--space-8) var(--space-4); }
.pill { display: inline-block; justify-self: start; border: 2px solid var(--fg); border-radius: 999px; padding: var(--space-1) var(--space-4); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.slide h1 { font-size: clamp(2rem, 8vw, 5.5rem); line-height: 1; }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><p class="pill">[Etiqueta]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="bloques"><h2>[Una afirmación]</h2><div class="blocks"><div class="block-1"><p class="label">01</p><h3>[Punto 1]</h3><p>[Su apoyo]</p></div><div class="block-2"><p class="label">02</p><h3>[Punto 2]</h3><p>[Su apoyo]</p></div><div class="block-3"><p class="label">03</p><h3>[Punto 3]</h3><p>[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
