# Notas adhesivas

Adaptado de `design-templates/html-ppt-zhangzara-scatterbrain` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Lluvia de ideas, talleres, sesiones de ideación.

## Rasgos

- Pizarra de diseñador: papel hueso y notas adhesivas pastel.
- Notas levemente rotadas, con sombra suave.
- Anotaciones manuscritas sobre titulares slab.

## Tokens

```css
:root {
  --bg: #f7f5f0;
  --surface: #f7f5f0;
  --fg: #2d2a26;
  --muted: #5c564e;
  --border: #cbc8c4;
  --accent: #2d2a26;
  --accent-contrast: #ffffff;
  --font-display: Rockwell, "Roboto Slab", serif;
  --font-body: Rockwell, "Roboto Slab", serif;
  --radius: 3px;
  --block-1: #ffe066;
  --block-2: #a5d8ff;
  --block-3: #ffc9c9;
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
.blocks > * { min-height: 10rem; box-shadow: 2px 3px 15px color-mix(in srgb, var(--fg) 18%, transparent); }
.blocks > :nth-child(odd) { transform: rotate(-1.5deg); }
.blocks > :nth-child(even) { transform: rotate(1.5deg); }
.label { font-family: "Segoe Print", "Bradley Hand", cursive; color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="bloques"><h2>[Una afirmación]</h2><div class="blocks"><div class="block-1"><p class="label">01</p><h3>[Punto 1]</h3><p>[Su apoyo]</p></div><div class="block-2"><p class="label">02</p><h3>[Punto 2]</h3><p>[Su apoyo]</p></div><div class="block-3"><p class="label">03</p><h3>[Punto 3]</h3><p>[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
