# Juguetón

Adaptado de `design-templates/html-ppt-zhangzara-playful` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Lanzamientos indie, comunidades, pequeños negocios.

## Rasgos

- Duraznos cálidos con estructura negra; una sola temperatura en todo el mazo.
- Formas orgánicas: contornos de 3 px con radios irregulares.
- Geométrica con carácter en los titulares.

## Tokens

```css
:root {
  --bg: #f0c8a0;
  --surface: #f7dec6;
  --fg: #1a1a1a;
  --muted: #4a3f35;
  --border: #c6b3a0;
  --accent: #1a1a1a;
  --accent-contrast: #ffffff;
  --font-display: system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 2rem;
}
```

## Composición

```css
.panel { border: 3px solid var(--fg); border-radius: 60% 40% 55% 45% / 12% 18% 12% 18%; padding: var(--space-8) var(--space-4); }
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
.pill { display: inline-block; justify-self: start; border: 2px solid var(--fg); border-radius: 999px; padding: var(--space-1) var(--space-4); }
.slide h1 { font-size: clamp(2rem, 8vw, 5.5rem); line-height: 1; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><p class="pill">[Etiqueta]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="tres"><h2>[Una afirmación]</h2><div class="three"><div class="panel"><p class="label">01</p><h3>[Punto 1]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">02</p><h3>[Punto 2]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">03</p><h3>[Punto 3]</h3><p class="muted">[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
