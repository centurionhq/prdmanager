# Forms

Adapted from the upstream form validation rules.

- One column. A label above each field; a placeholder is not a label.
- Say what is required before the person submits, and mark optional fields rather than required ones when most are required.
- Validate on leaving the field, not on the first keystroke; clear the message as soon as the value is right.
- An error sits next to its field, says how to fix it, and is linked with `aria-describedby`.
- On submit failure keep every value, and summarize the errors at the top when there are several.
- The submit button says what happens ("Guardar cambios", not "Enviar").
- While submitting, the button shows it is busy and cannot be pressed twice.
- A destructive action is visually apart from the primary one and asks to confirm.
