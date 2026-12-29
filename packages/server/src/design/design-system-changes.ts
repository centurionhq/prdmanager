/** A system with the changes proposed in a conversation on it: what is not named stays as it was. */
import type { DesignSystemChanges, DesignSystemDocument } from '@prdm/contracts';

export function applyDesignSystemChanges(document: DesignSystemDocument, changes: DesignSystemChanges = {}): DesignSystemDocument {
  const { color, typography, spacing, radius, shadow, ...fields } = changes;
  const { tokens } = document;
  return {
    ...document,
    ...fields,
    tokens: {
      color: { light: { ...tokens.color.light, ...color?.light }, dark: { ...tokens.color.dark, ...color?.dark } },
      typography: { ...tokens.typography, ...typography },
      spacing: { ...tokens.spacing, ...spacing },
      radius: { ...tokens.radius, ...radius },
      shadow: { ...tokens.shadow, ...shadow },
    },
  };
}
