# Grafo nocturno

Adaptado de `design-templates/html-ppt-graphify-dark-graph` (MIT, Copyright (c) 2026 lewis). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Arquitecturas, mapas de dependencias, datos conectados.

## Rasgos

- Fondo casi negro con halos cálidos y azules difuminados.
- Diagramas de nodos y aristas en SVG como pieza central; texto en tarjetas de vidrio.
- Un color por tipo de nodo, siempre el mismo.

## Tokens

```css
:root {
  --bg: #06060c;
  --surface: #0e1020;
  --fg: #f0ece4;
  --muted: #b0a99e;
  --border: #40404b;
  --accent: #7eb8da;
  --accent-contrast: #111111;
  --font-display: system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 14px;
  --block-1: #e8a87c;
  --block-ink: #000000;
}
```

## Composición

```css
.slide { background-image: radial-gradient(circle at 8% 4%, color-mix(in srgb, var(--accent) 26%, transparent), transparent 45%), radial-gradient(circle at 95% 92%, color-mix(in srgb, var(--block-1, var(--accent)) 20%, transparent), transparent 45%); }
.graph { width: 100%; max-height: 14rem; fill: var(--surface); stroke: var(--accent); stroke-width: 1.5; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.panel { border: 1px solid var(--border); border-radius: var(--radius); padding: var(--space-4); }
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="grafo"><h2>[Qué se conecta con qué]</h2><svg class="graph" viewBox="0 0 300 100" role="img" aria-label="[Descripción del grafo]"><path d="M40 50 L150 20 L260 50 L150 80 Z M150 20 V80"/><circle cx="40" cy="50" r="12"/><circle cx="150" cy="20" r="12"/><circle cx="260" cy="50" r="12"/><circle cx="150" cy="80" r="12"/></svg><p class="muted">[Fuente]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```
