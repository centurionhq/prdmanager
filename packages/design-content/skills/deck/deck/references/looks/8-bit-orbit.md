# Órbita 8 bits

Adaptado de `design-templates/html-ppt-zhangzara-8-bit-orbit` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Videojuegos, herramientas para desarrolladores, hackatones.

## Rasgos

- Azul noche con rosa, cian y amarillo de arcade.
- Bordes de 4 px y sombras sólidas desplazadas, sin radios: todo es un bloque de píxel.
- Rótulos en monoespaciada mayúscula, como un marcador.

## Tokens

```css
:root {
  --bg: #0a0e27;
  --surface: #0f1b3d;
  --fg: #e2d5f2;
  --muted: #9d93b8;
  --border: #3d4465;
  --accent: #5edcf4;
  --accent-contrast: #111111;
  --font-display: ui-monospace, monospace;
  --font-body: ui-monospace, monospace;
  --radius: 0px;
  --block-1: #f0a6ca;
  --block-2: #f4d03f;
  --block-ink: #000000;
}
```

## Composición

```css
.slide { border: 4px solid var(--accent); }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
.panel { border: 2px solid var(--fg); box-shadow: 0.25rem 0.25rem 0 var(--block-1, var(--accent)); padding: var(--space-4); border-radius: var(--radius); }
h1, h2 { text-transform: uppercase; letter-spacing: 0.1em; }
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="tres"><h2>[Una afirmación]</h2><div class="three"><div class="panel"><p class="label">01</p><h3>[Punto 1]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">02</p><h3>[Punto 2]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">03</p><h3>[Punto 3]</h3><p class="muted">[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
