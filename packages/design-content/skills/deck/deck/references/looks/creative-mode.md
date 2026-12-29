# Modo creativo

Adaptado de `design-templates/html-ppt-zhangzara-creative-mode` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Agencias, estudios de diseño, revisiones de marca.

## Rasgos

- Papel crema con verde bosque, rosa, naranja y mostaza sobre estructura negra.
- Bordes negros de 4 px y sombra sólida naranja doble en la pieza principal.
- Display ultra pesado en mayúscula.

## Tokens

```css
:root {
  --bg: #efe9d9;
  --surface: #efe9d9;
  --fg: #0f0f0f;
  --muted: #4c4a44;
  --border: #beb9ad;
  --accent: #1f8a4c;
  --accent-contrast: #000000;
  --font-display: "Arial Black", system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
  --block-1: #f06ca8;
  --block-2: #f27a40;
  --block-3: #f5c518;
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
.blocks > * { border: 4px solid var(--fg); }
.panel { border: 2px solid var(--fg); box-shadow: 0.75rem 0.75rem 0 var(--block-2, var(--accent)); padding: var(--space-4); border-radius: var(--radius); }
h1, h2 { text-transform: uppercase; letter-spacing: 0.1em; font-weight: 900; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><p class="panel">[La idea en una línea]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="bloques"><h2>[Una afirmación]</h2><div class="blocks"><div class="block-1"><p class="label">01</p><h3>[Punto 1]</h3><p>[Su apoyo]</p></div><div class="block-2"><p class="label">02</p><h3>[Punto 2]</h3><p>[Su apoyo]</p></div><div class="block-3"><p class="label">03</p><h3>[Punto 3]</h3><p>[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
