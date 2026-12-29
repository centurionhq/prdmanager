# Plano de arquitectura

Adaptado de `design-templates/html-ppt-knowledge-arch-blueprint` (MIT, Copyright (c) 2026 lewis). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Retrospectivas de incidentes, arquitectura, causas raíz.

## Rasgos

- Papel crema con rejilla de plano y un rojo óxido para la conclusión.
- Flujos como cajas unidas por flechas; etiquetas de sección muy espaciadas.
- Una caja óxido por diapositiva: el hallazgo.

## Tokens

```css
:root {
  --bg: #f0eae0;
  --surface: #f8f4ec;
  --fg: #1a1a1a;
  --muted: #555555;
  --border: #c7c4be;
  --accent: #b5392a;
  --accent-contrast: #ffffff;
  --font-display: system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 10px;
}
```

## Composición

```css
.slide { background-image: linear-gradient(var(--border) 1px, transparent 1px), linear-gradient(90deg, var(--border) 1px, transparent 1px); background-size: 3rem 3rem; }
.flow { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); }
.node { background: var(--surface); border: 1px solid var(--fg); border-radius: var(--radius); padding: var(--space-3) var(--space-4); }
.insight { background: var(--accent); color: var(--accent-contrast); border-radius: var(--radius); padding: var(--space-3) var(--space-4); justify-self: start; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="flujo"><h2>[Cómo ocurrió]</h2><div class="flow"><span class="node">[Paso]</span><span aria-hidden="true">→</span><span class="node">[Paso]</span><span aria-hidden="true">→</span><span class="node">[Falla]</span></div><p class="insight">[Causa raíz]</p><aside class="notes">[Lo que dice el orador]</aside></section>
```
