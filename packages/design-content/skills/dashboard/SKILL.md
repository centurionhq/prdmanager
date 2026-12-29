---
name: Panel
when: Cifras y una lista para seguir un estado
kinds: dashboard
status: ready
---

# Dashboard

A panel that answers a few questions at a glance. Say which questions before choosing the blocks. Figures without a source are gaps, never examples.

## Before writing

Read every page of `seed.html`, `references/layouts.md`, `references/checklist.md` and `craft/anti-generic.md` with `read_skill_file`. Writing is refused until you have. Read the other craft references that apply.

## How to work

1. Start the design's file from `seed.html`. Replace the block between `tokens:start` and `tokens:end` with the tokens of the active design system.
2. Choose the layouts from `references/layouts.md` before writing copy, and say which in one line.
3. Fill them with the copy of the request and the document. Where a fact is missing write "[dato pendiente]"; do not invent it. Write in the language the person uses.
4. Go through `references/checklist.md`. Fix every P0 before delivering.

A design has no scripts and loads nothing from outside: no web fonts, remote images or stylesheets. Draw what you need with CSS and inline SVG.

## Live data

When the request names bindings such as `proyecto:ordenes.abiertas`, write each on the element that shows it with `data-cn-bind="proyecto:ordenes.abiertas"` and put "Sin dato" inside. The server writes the value when the design is shown. Use only the bindings the request names.
