# Obsidiana

Adaptado de `design-templates/html-ppt-obsidian-claude-gradient` (MIT, Copyright (c) 2026 lewis). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Adopción de IA, plataformas de desarrollo, retorno.

## Rasgos

- Gris obsidiana de repositorio con un resplandor azul y rejilla apenas visible.
- Composición centrada: etiqueta, titular, tres tarjetas.
- Estados en verde, amarillo y rojo sólo cuando significan estado.

## Tokens

```css
:root {
  --bg: #0d1117;
  --surface: #161b22;
  --fg: #e6edf3;
  --muted: #8b949e;
  --border: #444950;
  --accent: #58a6ff;
  --accent-contrast: #111111;
  --font-display: system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 14px;
}
```

## Composición

```css
.slide { text-align: center; justify-items: center; background-image: radial-gradient(ellipse at 28% 38%, color-mix(in srgb, var(--accent) 22%, transparent), transparent 60%); }
.panel { border: 1px solid var(--border); border-radius: var(--radius); padding: var(--space-4); }
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
.slide .tag { border: 1px solid var(--accent); border-radius: 999px; padding: var(--space-1) var(--space-3); font-size: var(--text-xs); text-transform: uppercase; letter-spacing: 0.12em; }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="tag">[Tema]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="tres"><h2>[Una afirmación]</h2><div class="three"><div class="panel"><p class="label">01</p><h3>[Punto 1]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">02</p><h3>[Punto 2]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">03</p><h3>[Punto 3]</h3><p class="muted">[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
