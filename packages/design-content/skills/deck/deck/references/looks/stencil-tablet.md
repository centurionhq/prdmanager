# Tablilla esténcil

Adaptado de `design-templates/html-ppt-zhangzara-stencil-tablet` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Museos, patrimonio, arquitectura, investigación.

## Rasgos

- Hueso y papel con una paleta de tierras (siena, magenta, naranja, verde azulado).
- Bloques de tablilla redondeados con borde de 2 px, como un manual de campo arqueológico.
- Titulares ultra pesados en mayúscula con cortes de esténcil.

## Tokens

```css
:root {
  --bg: #e2dcc9;
  --surface: #f4efe0;
  --fg: #0a0a0a;
  --muted: #55503f;
  --border: #c1bdb1;
  --accent: #a06a3c;
  --accent-contrast: #ffffff;
  --font-display: "Arial Black", system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 22px;
  --block-1: #ee7a2e;
  --block-2: #e58bb4;
  --block-3: #8fbf6a;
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
.blocks > * { border: 2px solid var(--fg); border-radius: 1.5rem; }
h1, h2 { text-transform: uppercase; letter-spacing: 0.1em; font-weight: 900; }
.stencil { background: repeating-linear-gradient(90deg, var(--accent) 0 2.5rem, transparent 2.5rem 2.75rem); height: 0.5rem; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><div class="stencil" aria-hidden="true"></div><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="bloques"><h2>[Una afirmación]</h2><div class="blocks"><div class="block-1"><p class="label">01</p><h3>[Punto 1]</h3><p>[Su apoyo]</p></div><div class="block-2"><p class="label">02</p><h3>[Punto 2]</h3><p>[Su apoyo]</p></div><div class="block-3"><p class="label">03</p><h3>[Punto 3]</h3><p>[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
