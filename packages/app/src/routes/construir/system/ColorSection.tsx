/** The color category of a system (SDD-153, WO-1016): saving writes a new version. */
import type { ReactElement } from 'react';
import type { DesignTokens } from '@prdm/contracts';
import { ColorTokens } from '../../../components/ColorTokens/ColorTokens.js';

export interface TokenSectionProps {
  readonly tokens: DesignTokens;
  /** Without it the tokens are only read. Rejects with the message to show. */
  readonly onSave?: (tokens: DesignTokens) => Promise<void>;
}

export function ColorSection({ tokens, onSave }: TokenSectionProps): ReactElement {
  return <ColorTokens colors={tokens.color} onSave={onSave && ((color) => onSave({ ...tokens, color: { light: { ...color.light }, dark: { ...color.dark } } }))} />;
}
