# Azul profesional

Adaptado de `design-templates/html-ppt-zhangzara-blue-professional` (MIT, Copyright (c) 2026 Zara Zhang). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Ventas B2B, consultoría, informes a inversores.

## Rasgos

- Papel crema, tinta negra y un solo azul cobalto eléctrico.
- Sin adornos: jerarquía por tamaño y aire.
- Numeración en círculos cobalto; tarjetas con filete fino.

## Tokens

```css
:root {
  --bg: #fdfae7;
  --surface: #fffdf2;
  --fg: #111111;
  --muted: #6b6b6b;
  --border: #cbc9c1;
  --accent: #1e2bfa;
  --accent-contrast: #ffffff;
  --font-display: system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 12px;
}
```

## Composición

```css
.panel { border: 1px solid var(--border); border-radius: var(--radius); padding: var(--space-4); }
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
.label { display: inline-grid; place-items: center; justify-self: start; min-width: 2.5rem; min-height: 2.5rem; padding: 0 var(--space-3); border-radius: 999px; background: var(--accent); color: var(--accent-contrast); }
.label { text-transform: uppercase; letter-spacing: 0.1em; }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="tres"><h2>[Una afirmación]</h2><div class="three"><div class="panel"><p class="label">01</p><h3>[Punto 1]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">02</p><h3>[Punto 2]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">03</p><h3>[Punto 3]</h3><p class="muted">[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
