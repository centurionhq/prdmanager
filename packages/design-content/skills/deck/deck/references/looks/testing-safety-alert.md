# Alerta de seguridad

Adaptado de `design-templates/html-ppt-testing-safety-alert` (MIT, Copyright (c) 2026 lewis). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Riesgos, incidentes, cumplimiento, pruebas.

## Rasgos

- Blanco cálido de alto contraste con franja diagonal de peligro arriba.
- Etiqueta de severidad por diapositiva: rojo bloquea, ámbar advierte, verde pasa.
- Listas de verificación con resultado explícito en texto, no sólo en color.

## Tokens

```css
:root {
  --bg: #fffaf7;
  --surface: #ffffff;
  --fg: #14141a;
  --muted: #4a4955;
  --border: #cbcbcd;
  --accent: #e0314a;
  --accent-contrast: #000000;
  --font-display: system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 10px;
}
```

## Composición

```css
.slide { border-top: 0.875rem solid var(--accent); border-image: repeating-linear-gradient(45deg, var(--accent) 0 1.125rem, var(--fg) 1.125rem 2.25rem) 14 0 0 0; }
.alert { display: inline-block; justify-self: start; background: var(--accent); color: var(--accent-contrast); border-radius: var(--radius); padding: var(--space-2) var(--space-4); font-weight: 800; text-transform: uppercase; letter-spacing: 0.12em; }
.panel { border: 1px solid var(--border); border-radius: var(--radius); padding: var(--space-4); }
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="alert">Crítico</p><h1>[Riesgo]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="tres"><h2>[Una afirmación]</h2><div class="three"><div class="panel"><p class="label">01</p><h3>[Punto 1]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">02</p><h3>[Punto 2]</h3><p class="muted">[Su apoyo]</p></div><div class="panel"><p class="label">03</p><h3>[Punto 3]</h3><p class="muted">[Su apoyo]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
