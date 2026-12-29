# Cuadrícula cobalto

Adaptado de `design-templates/html-ppt-zhangzara-cobalt-grid` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Boletines de investigación, informes de tendencias, estudios.

## Rasgos

- Estrictamente bicromo: cobalto sobre crema.
- Papel cuadriculado tenue y bloques escalonados de píxel en una esquina.
- Titulares serif en itálica; tablas en monoespaciada.

## Tokens

```css
:root {
  --bg: #f0ebde;
  --surface: #f0ebde;
  --fg: #1f2be0;
  --muted: #4f5ae4;
  --border: #c2c1de;
  --accent: #1f2be0;
  --accent-contrast: #ffffff;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.slide { background-image: linear-gradient(var(--border) 1px, transparent 1px), linear-gradient(90deg, var(--border) 1px, transparent 1px); background-size: 2.5rem 2.5rem; }
.slide h1, .slide h2 { font-style: italic; font-weight: 500; }
.stairs { width: 4.5rem; height: 3rem; background: linear-gradient(var(--fg), var(--fg)) 0 100% / 1.5rem 1rem no-repeat, linear-gradient(var(--fg), var(--fg)) 50% 50% / 1.5rem 1rem no-repeat, linear-gradient(var(--fg), var(--fg)) 100% 0 / 1.5rem 1rem no-repeat; }
.rule { border-top: 1px solid var(--border); padding-top: var(--space-4); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><div class="stairs" aria-hidden="true"></div><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="lista"><h2>[Una afirmación]</h2><div class="rule"><p><strong>[Ítem 1]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 2]</strong> — [detalle]</p></div><div class="rule"><p><strong>[Ítem 3]</strong> — [detalle]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
