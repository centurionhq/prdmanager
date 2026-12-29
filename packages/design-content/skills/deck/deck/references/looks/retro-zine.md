# Fanzine

Adaptado de `design-templates/html-ppt-zhangzara-retro-zine` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Publicaciones, música y artes, lanzamientos artesanales.

## Rasgos

- Impresión risográfica a dos tintas: verde bosque sobre kraft y crema.
- Titulares condensados altos, una anotación manuscrita y recortes torcidos.
- Bordes de 3 px como pegados a mano.

## Tokens

```css
:root {
  --bg: #c8b99a;
  --surface: #f4efe6;
  --fg: #1a1a1a;
  --muted: #4f4a40;
  --border: #c4c0b9;
  --accent: #008f4d;
  --accent-contrast: #111111;
  --font-display: "Arial Narrow", "Roboto Condensed", Impact, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.slide h1 { font-size: clamp(2.5rem, 10vw, 7rem); line-height: 1; text-transform: uppercase; letter-spacing: 0.02em; }
.cut { border: 3px solid var(--fg); background: var(--accent); color: var(--accent-contrast); padding: var(--space-3) var(--space-4); transform: rotate(-1.5deg); justify-self: start; }
.scrawl { font-family: "Segoe Print", "Bradley Hand", cursive; }
h2 { text-transform: uppercase; letter-spacing: 0.1em; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><p class="cut">[Número o edición]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="nota"><h2>[Una afirmación]</h2><p>[Texto]</p><p class="scrawl">[Nota al margen]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```
