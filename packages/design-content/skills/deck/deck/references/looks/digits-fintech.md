# Cifras suizas

Adaptado de `skills/digits-fintech-swiss-template` (Apache-2.0, ver NOTICE). Reescrito para Centurion: sin scripts, fuentes web ni recursos externos.

Para: Métricas financieras, resultados, producto fintech.

## Rasgos

- Papel, negro y lima: rejilla suiza de celdas desiguales.
- Una celda negra, una lima y el resto papel; la cifra es el protagonista.
- Metadatos diminutos en las esquinas.

## Tokens

```css
:root {
  --bg: #f2f2ed;
  --surface: #f2f2ed;
  --fg: #0a0a0a;
  --muted: #54544e;
  --border: #bfbfbb;
  --accent: #e2ff41;
  --accent-contrast: #111111;
  --font-display: system-ui, sans-serif;
  --font-body: system-ui, sans-serif;
  --radius: 0px;
}
```

## Composición

```css
.bento { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: var(--space-3); }
.bento > * { border: 1px solid var(--border); padding: var(--space-4); min-height: 8rem; }
.bento > .dark { background: var(--fg); color: var(--bg); }
.bento > .lime { background: var(--accent); color: var(--accent-contrast); }
.bento .muted { color: inherit; }
.label { text-transform: uppercase; letter-spacing: 0.1em; font-family: var(--font-mono); color: var(--fg); }
@media (max-width: 40rem) { .cols, .three, .bento { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
@media (max-width: 40rem) { .cols, .three, .blocks { grid-template-columns: 1fr; } .slide { aspect-ratio: auto; } }
```

## Diapositivas

```html
<section class="slide" id="portada"><p class="label">[Ocasión]</p><h1>[Título]</h1><p class="muted">[Quién] · [Fecha]</p><aside class="notes">[Lo que dice el orador]</aside></section>
<section class="slide" id="rejilla"><h2>[Qué muestran]</h2><div class="bento"><div class="dark"><p class="figure">[Cifra]</p><p class="muted">[Fuente]</p></div><div class="lime"><p>[Dato]</p></div><div><p>[Dato]</p></div></div><aside class="notes">[Lo que dice el orador]</aside></section>
```
