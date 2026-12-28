---
name: Slide deck
when: A presentation of slides, one idea each
kinds: deck
status: ready
---

# Slide deck

Each slide is a 16:9 section with one idea. Write the list of slide titles first: read in order they should tell the whole story.

## Before writing

Read every page of `seed.html`, `references/layouts.md` and `references/checklist.md` with `read_skill_file`. Writing is refused until you have. Read the craft references that apply (`craft/anti-generic.md` always).

## How to work

1. Start the design's file from `seed.html`. Replace the block between `tokens:start` and `tokens:end` with the tokens of the active design system.
2. Choose the layouts from `references/layouts.md` before writing copy, and say which in one line.
3. Fill them with the copy of the request and the document. Where a fact is missing write "[dato pendiente]"; do not invent it. Write in the language the person uses.
4. Go through `references/checklist.md`. Fix every P0 before delivering.

A design has no scripts and loads nothing from outside: no web fonts, remote images or stylesheets. Draw what you need with CSS and inline SVG.
