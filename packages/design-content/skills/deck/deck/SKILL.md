---
name: Presentación
when: Diapositivas con una idea cada una; 46 aspectos
kinds: deck
status: ready
---

# Slide deck

Each slide is a 16:9 section with one idea: a `<section class="slide">` directly in `<body>`, with its own `id` (`s1`, `s2`…). What the speaker says goes in an `<aside class="notes">` inside that slide; it is never shown on it. Write the list of slide titles first: read in order they should tell the whole story.

## Before writing

Read every page of `seed.html`, `references/layouts.md`, `references/checklist.md` and `craft/anti-generic.md` with `read_skill_file`. Writing is refused until you have. Read the other craft references that apply.

## How to work

1. Start the design's file from `seed.html`. Replace the block between `tokens:start` and `tokens:end` with the tokens of the active design system.
2. Choose the layouts from `references/layouts.md` before writing copy, and say which in one line.
3. Fill them with the copy of the request and the document. Where a fact is missing write "[dato pendiente]"; do not invent it. Write in the language the person uses.
4. Go through `references/checklist.md`. Fix every P0 before delivering.

## Looks

When the person asks for a visual style, or names one, read `references/looks.md`, pick one and read its file. A look brings a token block, composition rules and sample slides.

- No active design system: put the look's variables inside the token block and add its composition rules to the `<style>`.
- Active design system: keep its colors and fonts, and take only the composition rules and the slide structure. Do not copy the look's color variables.

A design has no scripts and loads nothing from outside: no web fonts, remote images or stylesheets. Draw what you need with CSS and inline SVG.
