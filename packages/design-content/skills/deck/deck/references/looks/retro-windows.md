# Ventanas retro

Adaptado de `design-templates/html-ppt-zhangzara-retro-windows` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Nostalgia noventosa, historia de la tecnología.

## Rasgos

- Escritorio verde azulado y ventanas grises con barra de título azul marino.
- Bordes biselados: claro arriba y a la izquierda, oscuro abajo y a la derecha.
- Cada diapositiva es una ventana; los datos, en su interior hundido.

## Tokens

```css
:root {
  --bg: #1a9a9a;
  --surface: #c0c0c0;
  --fg: #000000;
  --muted: #232323;
  --border: #969696;
  --accent: #000080;
  --accent-contrast: #ffffff;
  --font-display: ui-monospace, monospace;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.slide { border: 3px outset var(--surface); align-content: start; }
.titlebar { background: var(--accent); color: var(--accent-contrast); padding: var(--space-1) var(--space-3); font-weight: 700; }
.panel { border: 2px inset var(--surface); padding: var(--space-4); background: var(--surface); }
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="titlebar">[presentacion.exe]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="tres"><p class="titlebar">[puntos.txt]</p><h2>[Una afirmación]</h2><div class="three"><p class="panel">[Punto]</p><p class="panel">[Punto]</p><p class="panel">[Punto]</p></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
