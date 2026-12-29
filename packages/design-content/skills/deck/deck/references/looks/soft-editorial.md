# Editorial suave

Adaptado de `design-templates/html-ppt-zhangzara-soft-editorial` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Historias de marca, galerías, bodas y estilo de vida.

## Rasgos

- Papel cálido con rosa, limón, rubor y salvia como manchas amplias.
- Serif de alto contraste, liviana; sin prisa y con mucho aire.
- Bloques de radio 28 px sin borde.

## Tokens

```css
:root {
  --bg: #f2eedf;
  --surface: #faf7ec;
  --fg: #2a241b;
  --muted: #6d6455;
  --border: #ccc9be;
  --accent: #2a241b;
  --accent-contrast: #ffffff;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 28px;
  --block-1: #e1a4c2;
  --block-2: #d6dd63;
  --block-3: #b7c7a8;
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
.slide h1, .slide h2 { font-weight: 400; }
.blocks > * { border-radius: 1.75rem; padding: var(--space-6); }
.slide h1 { font-size: clamp(2rem, 8vw, 5.5rem); line-height: 1; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="bloques"><h2>[Una afirmación]</h2><div class="blocks"><div class="block-1"><p class="label">01</p><h3>[Punto 1]</h3><p>[Su apoyo]</p></div><div class="block-2"><p class="label">02</p><h3>[Punto 2]</h3><p>[Su apoyo]</p></div><div class="block-3"><p class="label">03</p><h3>[Punto 3]</h3><p>[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
