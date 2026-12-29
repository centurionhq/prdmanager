# Mesa larga

Adaptado de `design-templates/html-ppt-zhangzara-long-table` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Cenas, comunidades, restaurantes, membresías.

## Rasgos

- Bicromo: óxido sobre crema mantecosa, en texto, bordes y botones.
- Titulares grotescos pesados en mayúscula; cuerpo en serif itálica.
- Píldoras con contorno de 1,5 px y fichas de datos delineadas.

## Tokens

```css
:root {
  --bg: #faf1e2;
  --surface: #faf1e2;
  --fg: #b53d2a;
  --muted: #8e2d1f;
  --border: #ebc9ba;
  --accent: #b53d2a;
  --accent-contrast: #ffffff;
  --font-display: "Arial Black", system-ui, sans-serif;
  --font-body: ui-serif, Georgia, "Times New Roman", serif;
  --radius: 999px;
}
```

## Composición

```css
.slide { border-radius: 1.5rem; }
h1, h2 { text-transform: uppercase; letter-spacing: 0.1em; font-weight: 800; }
.slide p { font-style: italic; }
.pill { display: inline-block; justify-self: start; border: 2px solid var(--fg); border-radius: 999px; padding: var(--space-1) var(--space-4); }
.panel { border: 1px solid var(--fg); border-radius: 1.5rem; padding: var(--space-4); }
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><p class="pill">[Reservar]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="tres"><h2>[Una afirmación]</h2><div class="three"><div class="panel"><p class="label">01</p><h3>[Punto 1]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">02</p><h3>[Punto 2]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">03</p><h3>[Punto 3]</h3><p class="muted">[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
