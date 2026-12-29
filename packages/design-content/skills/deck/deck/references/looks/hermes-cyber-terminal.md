# Terminal cibernética

Adaptado de `design-templates/html-ppt-hermes-cyber-terminal` (MIT, Copyright (c) 2026 lewis). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Guías prácticas para ingeniería, configuración, costos.

## Rasgos

- Terminal oscura con verde y cian, líneas de barrido y rejilla tenue.
- Cabecera de ventana con tres puntos; comandos precedidos de «$».
- Comparaciones en columnas monoespaciadas.

## Tokens

```css
:root {
  --bg: #0a0c10;
  --surface: #12141a;
  --fg: #e4e2d8;
  --muted: #8a8892;
  --border: #404144;
  --accent: #7ed3a4;
  --accent-contrast: #111111;
  --font-display: ui-monospace, monospace;
  --font-body: ui-monospace, monospace;
  --radius: 8px;
}
```

## Composición

```css
.slide { background-image: repeating-linear-gradient(0deg, transparent 0 3px, color-mix(in srgb, var(--border) 40%, transparent) 3px 4px); }
.slide { align-content: start; }
.term { border: 1px solid var(--accent); border-radius: var(--radius); padding: var(--space-4); font-family: var(--font-mono); white-space: pre-wrap; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.slide h1, .slide h2 { color: var(--accent); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="comando"><p class="label">[sesión]</p><h2>[Qué se hace]</h2><p class="term">$ [comando]
[salida]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```
