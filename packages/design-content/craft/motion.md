# Motion

Adapted from the upstream animation discipline rules. Designs carry no scripts: motion is CSS only.

- Motion explains a change (something appeared, moved, was confirmed). If it explains nothing, remove it.
- 120 to 200ms for hover and press, 200 to 300ms for panels, never above 500ms.
- Ease out on entering, ease in on leaving.
- Animate `opacity` and `transform` only.
- No looping decoration.
- Always honour `@media (prefers-reduced-motion: reduce)` by removing transitions and animations.
