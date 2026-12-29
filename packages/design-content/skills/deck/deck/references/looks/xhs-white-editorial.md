# Blanco de revista

Adaptado de `design-templates/html-ppt-xhs-white-editorial` (MIT, Copyright (c) 2026 lewis). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Artículos ilustrados, opinión, guías para redes.

## Rasgos

- Blanco limpio con una sola línea multicolor como firma.
- Titular muy grande de revista y, debajo, tarjetas en tintes suaves.
- Etiqueta redondeada arriba y número de página a la derecha.

## Tokens

```css
:root {
  --bg: #ffffff;
  --surface: #ffffff;
  --fg: #111318;
  --muted: #475467;
  --border: #cbcbcc;
  --accent: #7b61ff;
  --accent-contrast: #000000;
  --font-display: system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 18px;
  --block-1: #eef4ff;
  --block-2: #edfdf3;
  --block-3: #fff5ea;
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
.spectrum { height: 0.375rem; width: 10rem; border-radius: 999px; background: linear-gradient(90deg, var(--accent), var(--block-1, var(--border)), var(--block-2, var(--muted)), var(--block-3, var(--fg))); }
.slide h1 { font-size: clamp(2rem, 8vw, 5.25rem); line-height: 1; font-weight: 800; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><div class="spectrum" aria-hidden="true"></div><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="bloques"><h2>[Una afirmación]</h2><div class="blocks"><div class="block-1"><p class="label">01</p><h3>[Punto 1]</h3><p>[Su apoyo]</p></div><div class="block-2"><p class="label">02</p><h3>[Punto 2]</h3><p>[Su apoyo]</p></div><div class="block-3"><p class="label">03</p><h3>[Punto 3]</h3><p>[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
