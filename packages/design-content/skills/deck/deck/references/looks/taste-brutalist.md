# Telemetría brutalista

Adaptado de `design-templates/html-ppt-taste-brutalist` (Apache-2.0; destilado de Leonxlnx/taste-skill, MIT, Copyright (c) 2026 Leonxlnx). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Post mortems, operaciones, tableros técnicos.

## Rasgos

- Carbón de monitor apagado, fósforo blanco y rojo de peligro; verde sólo para «en línea».
- Barra superior de metadatos en celdas y sintaxis ASCII; densidad antes que adorno.
- Líneas de barrido; sin radios ni sombras.

## Tokens

```css
:root {
  --bg: #0b0b0b;
  --surface: #131312;
  --fg: #ececea;
  --muted: #9f9f9c;
  --border: #434342;
  --accent: #e61919;
  --accent-contrast: #ffffff;
  --font-display: "Arial Black", system-ui, sans-serif;
  --font-body: ui-monospace, monospace;
  --radius: 0px;
}
```

## Composición

```css
.slide { background-image: repeating-linear-gradient(0deg, transparent 0 3px, color-mix(in srgb, var(--border) 40%, transparent) 3px 4px); }
.slide { align-content: start; }
.slide .topbar { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--space-3); border-bottom: 1px solid var(--border); padding-bottom: var(--space-2); font-size: var(--text-xs); text-transform: uppercase; letter-spacing: 0.16em; }
h1, h2 { text-transform: uppercase; letter-spacing: 0.1em; }
.cells { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border: 1px solid var(--border); }
.cells > * { padding: var(--space-3); border-right: 1px solid var(--border); }
@media (max-width: 40rem) { .cols, .three, .cells { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="topbar"><span>[Sistema]</span><span>[Revisión]</span><span>[Fecha]</span></p><h1>[Título]</h1><p class="muted">&gt;&gt;&gt; [Resumen]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="celdas"><h2>[ Estado ]</h2><div class="cells"><p>[Indicador]: [valor]</p><p>[Indicador]: [valor]</p><p>[Indicador]: [valor]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
