# Principios en borgoña

Adaptado de `skills/editorial-burgundy-principles-template` (Apache-2.0, ver NOTICE). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Principios de equipo, valores, manifiestos.

## Rasgos

- Borgoña profundo, rubor y un oro suave.
- Portada, ocho principios en fichas numeradas «/ 01», cierre.
- Serif con itálicas; fichas algo más claras que el fondo.

## Tokens

```css
:root {
  --bg: #5a1f2e;
  --surface: #7f2b43;
  --fg: #f8d8de;
  --muted: #e9bcc6;
  --border: #9a5165;
  --accent: #e4cd74;
  --accent-contrast: #111111;
  --font-display: ui-serif, Georgia, "Times New Roman", serif;
  --font-body: system-ui, sans-serif;
  --radius: 18px;
}
```

## Composición

```css
.slide h1, .slide h2 { font-weight: 400; }
.slide em { font-style: italic; color: var(--accent); }
.panel { background: var(--surface); border-radius: var(--radius); padding: var(--space-4); }
.panel .muted { color: inherit; }
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="tres"><h2>[Una afirmación]</h2><div class="three"><div class="panel"><p class="label">01</p><h3>[Punto 1]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">02</p><h3>[Punto 2]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">03</p><h3>[Punto 3]</h3><p class="muted">[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
