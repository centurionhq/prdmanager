# Notas de campo

Adaptado de `skills/field-notes-editorial-template` (Apache-2.0, ver NOTICE). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Informes trimestrales, hallazgos para gerencia.

## Rasgos

- Papel cálido con tarjetas pastel (lima, rosa, durazno) sobre tinta.
- Cada diapositiva mezcla una tarjeta grande de hallazgo con dos chicas.
- Donde falta un dato, «—».

## Tokens

```css
:root {
  --bg: #f4f0e8;
  --surface: #faf7f0;
  --fg: #181715;
  --muted: #5f5b54;
  --border: #c8c6c0;
  --accent: #181715;
  --accent-contrast: #ffffff;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 24px;
  --block-1: #c9d57a;
  --block-2: #e4b8cc;
  --block-3: #e9cbaf;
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
.blocks { grid-template-columns: 2fr 1fr 1fr; }
.blocks > * { border-radius: 1.5rem; padding: var(--space-6); }
.slide h1, .slide h2 { font-weight: 400; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="bloques"><h2>[Una afirmación]</h2><div class="blocks"><div class="block-1"><p class="label">01</p><h3>[Punto 1]</h3><p>[Su apoyo]</p></div><div class="block-2"><p class="label">02</p><h3>[Punto 2]</h3><p>[Su apoyo]</p></div><div class="block-3"><p class="label">03</p><h3>[Punto 3]</h3><p>[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
