# Fuera de hora

Adaptado de `skills/after-hours-editorial-template` (Apache-2.0, ver NOTICE). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Relatos de moda y lujo en tres actos.

## Rasgos

- Negro de alta costura con magenta y grano apenas sugerido.
- Tres diapositivas como portadas de capítulo: título, manifiesto, cierre firmado.
- Transiciones lentas con CSS, apagadas con movimiento reducido.

## Tokens

```css
:root {
  --bg: #0c090b;
  --surface: #171115;
  --fg: #f4e9ee;
  --muted: #b39aa6;
  --border: #484145;
  --accent: #d0679c;
  --accent-contrast: #111111;
  --font-display: "Bodoni 72", Didot, Georgia, serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.slide { justify-items: center; text-align: center; border: 1px solid var(--border); outline: 1px solid var(--border); outline-offset: -0.75rem; }
.slide h1 { font-size: clamp(2rem, 8vw, 6rem); line-height: 1; font-weight: 400; font-style: italic; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.slide .quote { font-family: var(--font-display); font-size: clamp(1.25rem, 3.5vw, 2.5rem); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="cita"><p class="quote">«[Cita con fuente]»</p><p class="label">[Quién la dijo]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```
