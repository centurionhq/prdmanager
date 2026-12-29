# Tarjetas pastel

Adaptado de `design-templates/html-ppt-xhs-pastel-card` (MIT, Copyright (c) 2026 lewis). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Portadas para redes, guías breves, bienestar.

## Rasgos

- Fondo crema con manchas macarón (durazno, menta, lila) desenfocadas.
- Grandes tarjetas de color, una palabra clave por tarjeta.
- Titulares serif; chips blancos con punto de color.

## Tokens

```css
:root {
  --bg: #fef8f1;
  --surface: #fef8f1;
  --fg: #2a2340;
  --muted: #5b5470;
  --border: #cfc9ca;
  --accent: #2a2340;
  --accent-contrast: #ffffff;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 28px;
  --block-1: #ffd8c2;
  --block-2: #c8ecd8;
  --block-3: #ddd0f5;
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
.slide { background-image: radial-gradient(circle at 96% 0%, var(--block-1, var(--border)), transparent 40%), radial-gradient(circle at 0% 100%, var(--block-3, var(--border)), transparent 40%); }
.blocks > * { border-radius: 1.75rem; padding: var(--space-6); }
.pill { display: inline-block; justify-self: start; border: 2px solid var(--fg); border-radius: 999px; padding: var(--space-1) var(--space-4); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><p class="pill">[Chip]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="bloques"><h2>[Una afirmación]</h2><div class="blocks"><div class="block-1"><p class="label">01</p><h3>[Punto 1]</h3><p>[Su apoyo]</p></div><div class="block-2"><p class="label">02</p><h3>[Punto 2]</h3><p>[Su apoyo]</p></div><div class="block-3"><p class="label">03</p><h3>[Punto 3]</h3><p>[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
