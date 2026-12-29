# Accessibility baseline

Adapted from the upstream accessibility baseline.

- Real elements: `button` for actions, `a` for navigation, `label` for every field, `table` with `th` for tabular data.
- One `h1`; headings do not skip levels.
- Every control can be reached and used with the keyboard, and shows focus: keep the outline, or draw one with `:focus-visible`.
- Touch targets are at least 44 by 44px on a phone.
- Images that say something have `alt`; decorative ones have `alt=""`. Icon-only buttons have `aria-label`.
- Body text is at least 14px on screen, 16px for form fields on a phone.
- Nothing is said by color alone.
- The layout works at 375px wide with no horizontal scroll, and with text enlarged to 200 percent.
- Set `lang` on `html` to the language of the copy.
