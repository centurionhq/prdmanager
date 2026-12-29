---
name: Prototipo web
when: Una pantalla de escritorio de un producto, para probar un flujo o una disposición
kinds: web_prototype
status: ready
---

# Web prototype

One self-contained screen of a web product, composed from the seed and its layouts. Several screens are sections with their own id, linked with `href="#id"`.

## Before writing

Read every page of `seed.html`, `references/layouts.md`, `references/checklist.md` and `craft/anti-generic.md` with `read_skill_file`. Writing is refused until you have. Read the other craft references that apply.

## How to work

1. Start the design's file from `seed.html`. Replace the block between `tokens:start` and `tokens:end` with the tokens of the active design system.
2. Choose the layouts from `references/layouts.md` before writing copy, and say which in one line.
3. Fill them with the copy of the request and the document. Where a fact is missing write "[dato pendiente]"; do not invent it. Write in the language the person uses.
4. Go through `references/checklist.md`. Fix every P0 before delivering.

## Guides

When the brief gives no visual direction, read `references/guides/art-direction.md`.

A design has no scripts and loads nothing from outside: no web fonts, remote images or stylesheets. Draw what you need with CSS and inline SVG.
