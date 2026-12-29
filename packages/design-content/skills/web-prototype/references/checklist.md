# Checklist

## P0

- [ ] Every color, font and radius comes from a token; no color is written outside the token block.
- [ ] No script, event handler or external resource.
- [ ] No bracketed placeholder is left except "[dato pendiente]" where a fact is really missing.
- [ ] No invented number, name, quote or customer.
- [ ] No emoji used as an icon.
- [ ] Only what the request or the document names: no navigation, sidebar, top bar or section nobody asked for in the request.
- [ ] No text inside the screen explaining the screen, how to use it or why it exists. It holds what the product's user would read while working.
- [ ] Filters and search, if any, sit in one row (`.filters`), never one full-width field under another.
- [ ] The main table is as wide as the content area, with nothing beside it.
- [ ] The main action is visible without scrolling.
- [ ] No horizontal scroll at 375px.
- [ ] Every field has a label.

## P1

- [ ] Empty, loading and error states are drawn or listed (`craft/states.md`).
- [ ] Accent is used at most twice per screen.
- [ ] Buttons say what happens.

## P2

- [ ] One distinctive choice that belongs to this product.
- [ ] Transitions respect `prefers-reduced-motion`.
