# Póster rotundo

Adaptado de `design-templates/html-ppt-zhangzara-bold-poster` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Manifiestos de marca, visión de fundadores, tapas editoriales.

## Rasgos

- Blanco y crema, tinta casi negra y un único rojo bombero.
- Un titular gigante por diapositiva ocupa la mitad del cuadro; el resto es mínimo.
- Poca densidad: una idea, mucho tamaño.

## Tokens

```css
:root {
  --bg: #ffffff;
  --surface: #f5f2ef;
  --fg: #1c1410;
  --muted: #6a5d55;
  --border: #c5c1be;
  --accent: #d8000f;
  --accent-contrast: #ffffff;
  --font-display: "Arial Black", system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 4px;
}
```

## Composición

```css
.slide h1 { font-size: clamp(2.25rem, 10vw, 7rem); line-height: 1; color: var(--accent); }
.bar { height: 0.75rem; width: 8rem; background: var(--accent); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.slide .quote { font-family: var(--font-display); font-size: clamp(1.5rem, 4vw, 3rem); line-height: 1.1; }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><div class="bar"></div><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="cita"><p class="quote">«[Cita con fuente]»</p><p class="label">[Quién la dijo]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```
