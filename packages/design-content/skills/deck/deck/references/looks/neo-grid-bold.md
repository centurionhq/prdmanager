# Neo rejilla

Adaptado de `design-templates/html-ppt-zhangzara-neo-grid-bold` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Charlas de fundadores, cifras, comparaciones.

## Rasgos

- Papel hueso, tinta negra y un amarillo neón usado con cuentagotas.
- Rejilla estricta: celdas separadas por líneas de 2 px.
- Mayúsculas pesadas; la cifra clave va sobre un bloque neón.

## Tokens

```css
:root {
  --bg: #ecece8;
  --surface: #f5f4ef;
  --fg: #0a0a0a;
  --muted: #55554f;
  --border: #c1c1bd;
  --accent: #e6ff3d;
  --accent-contrast: #111111;
  --font-display: system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0; border-top: 2px solid var(--fg); }
.panel { border-right: 2px solid var(--fg); border-bottom: 2px solid var(--fg); padding: var(--space-4); }
.hit { background: var(--accent); color: var(--accent-contrast); justify-self: start; padding: var(--space-4) var(--space-6); }
.hit .muted { color: inherit; }
h1, h2 { text-transform: uppercase; letter-spacing: 0.1em; font-weight: 800; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="cifra"><h2>[Qué muestra]</h2><div class="hit"><p class="figure">[Cifra]</p><p class="muted">[Fuente]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="tres"><h2>[Una afirmación]</h2><div class="three"><div class="panel"><p class="label">01</p><h3>[Punto 1]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">02</p><h3>[Punto 2]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">03</p><h3>[Punto 3]</h3><p class="muted">[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
