# Rejilla cruda

Adaptado de `design-templates/html-ppt-zhangzara-raw-grid` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Aceleradoras, comparaciones, portfolios.

## Rasgos

- Blanco, estructura negra y rosa suave y salvia como bloques planos.
- Bordes de 3 px y sombra sólida de 6 px: funcional antes que expresivo.
- Mayúsculas pesadas con espaciado amplio.

## Tokens

```css
:root {
  --bg: #ffffff;
  --surface: #ffffff;
  --fg: #0a0a0a;
  --muted: #4d4d4d;
  --border: #c9c9c9;
  --accent: #0a0a0a;
  --accent-contrast: #ffffff;
  --font-display: system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
  --block-1: #f2d4cf;
  --block-2: #e5edd6;
  --block-3: #f5f5f5;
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
.blocks > * { border: 3px solid var(--fg); box-shadow: 0.375rem 0.375rem 0 var(--fg); }
.slide { border: 3px solid var(--fg); }
h1, h2 { text-transform: uppercase; letter-spacing: 0.1em; font-weight: 800; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="bloques"><h2>[Una afirmación]</h2><div class="blocks"><div class="block-1"><p class="label">01</p><h3>[Punto 1]</h3><p>[Su apoyo]</p></div><div class="block-2"><p class="label">02</p><h3>[Punto 2]</h3><p>[Su apoyo]</p></div><div class="block-3"><p class="label">03</p><h3>[Punto 3]</h3><p>[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
