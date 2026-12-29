# Color

Adapted from the upstream craft rules on color.

- Every color comes from a token through `var(--name)`. Never write a color by hand outside the token block.
- Neutrals (`--bg`, `--surface`, `--fg`, `--muted`, `--border`) are 70 to 90 percent of the screen.
- One accent, `--accent`, 5 to 10 percent: at most two visible uses per screen, usually the primary action and one mark.
- `--success`, `--warning` and `--danger` say a state, never decorate, and never alone: add a word or an icon.
- A derived shade is `color-mix(in srgb, var(--accent) 12%, var(--surface))`, not a new color.
- Contrast: 4.5:1 for body text, 3:1 for text of 18px or more and for the edges of controls.
- No gradients as decoration. A flat surface with a clear type hierarchy reads better.
- Avoid pure black on pure white for long reading.
