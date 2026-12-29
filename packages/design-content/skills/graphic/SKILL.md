---
name: Pieza gráfica
when: Un afiche o una pieza de un solo vistazo
kinds: graphic
status: ready
---

# Graphic piece

A fixed canvas, set by where it will be published (square 1080, vertical 1080x1350, story 1080x1920, A-series poster). Ask if it is not said. Type and shape in CSS and inline SVG; there is no image generation.

## Before writing

Read every page of `seed.html`, `references/layouts.md`, `references/checklist.md` and `craft/anti-generic.md` with `read_skill_file`. Writing is refused until you have. Read the other craft references that apply.

## How to work

1. Start the design's file from `seed.html`. Replace the block between `tokens:start` and `tokens:end` with the tokens of the active design system.
2. Choose the layouts from `references/layouts.md` before writing copy, and say which in one line.
3. Fill them with the copy of the request and the document. Where a fact is missing write "[dato pendiente]"; do not invent it. Write in the language the person uses.
4. Go through `references/checklist.md`. Fix every P0 before delivering.

## Guides

To show a product inside a phone or a laptop, read `references/guides/device-showcase.md`.

A design has no scripts and loads nothing from outside: no web fonts, remote images or stylesheets. Draw what you need with CSS and inline SVG.
