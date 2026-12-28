/**
 * The closed protocol between the app and Centurion's bridge inside a design frame (ADR-013 D8). The design is
 * untrusted: anything that is not exactly one of these messages, for this load of the frame, is dropped, and
 * none of them performs a privileged action.
 *
 * These mirror `design-bridge.ts`, which arrives in `@prdm/contracts` with the preview server (WO-927); once
 * both branches are merged they should be imported from there.
 */
import { z } from 'zod';
import { designPathSchema } from '@prdm/contracts';

const TEXT_MAX = 200;
/** What of an element's text names it in the chip. */
const LABEL_TEXT_MAX = 60;

const session = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);

export const bridgeMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready'), session }),
  z.strictObject({ type: z.literal('select'), session, elementId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), tag: z.string().max(40), text: z.string().max(TEXT_MAX) }),
  z.strictObject({ type: z.literal('navigate'), session, path: designPathSchema }),
]);
export type BridgeMessage = z.infer<typeof bridgeMessageSchema>;

/** New for every load of the frame. */
export function newBridgeSession(): string {
  // Not `randomUUID`, which only exists in secure contexts.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface SelectedElement {
  readonly elementId: string;
  readonly label: string;
}

const KINDS: Readonly<Record<string, string>> = { a: 'enlace', button: 'botón', h1: 'título', h2: 'título', h3: 'título', img: 'imagen', p: 'texto', span: 'texto', li: 'ítem', ul: 'lista', ol: 'lista', table: 'tabla' };

export function selectedElement({ elementId, tag, text }: Extract<BridgeMessage, { type: 'select' }>): SelectedElement {
  const kind = KINDS[tag] ?? `elemento ${tag}`;
  const short = text.length > LABEL_TEXT_MAX ? `${text.slice(0, LABEL_TEXT_MAX)}…` : text;
  return { elementId, label: short === '' ? kind : `${kind} «${short}»` };
}

/** A design may only be framed from an http(s) origin other than the app's (ADR-013 D1). */
export function isIsolatedPreviewUrl(src: string, appOrigin: string): boolean {
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return false;
  }
  return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin !== appOrigin;
}
