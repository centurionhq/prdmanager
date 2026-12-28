# Typography

Adapted from the upstream craft rules on typography and typographic hierarchy.

- Scale: use the tokens `--text-xs` to `--text-2xl`. No more than 4 sizes on one screen, 6 in a whole design.
- Hierarchy comes from size, weight and space, in that order; color is the last resort. A reader should find the title, the sections and the body without reading.
- Three weights: 400 for reading, 500 for labels and controls, 600 for headings.
- Line height: 1.1 to 1.2 for headings, 1.5 to 1.6 for body, 1.4 for dense tables.
- Line length: 45 to 75 characters for running text (`max-width: 65ch`).
- Uppercase needs `letter-spacing` of at least `0.06em`, and is only for short labels.
- Large headings tighten slightly (`-0.01em` to `-0.02em`); small text does not.
- Numbers that are compared (prices, counts, dates) use `font-variant-numeric: tabular-nums` or `--font-mono`.
- At most two families: `--font-display` and `--font-body`, plus `--font-mono` for code and figures.
- No justified text on screen.
