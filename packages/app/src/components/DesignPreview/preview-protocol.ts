/**
 * The closed protocol between the app and Centurion's bridge inside a design frame (ADR-013 D8). The design is
 * untrusted: anything that is not exactly one of these messages is dropped, and none of them performs a
 * privileged action. The preview server's bridge (WO-931) has to speak these shapes.
 */
import { z } from 'zod';

/** What the app posts to the frame, together with its end of the channel. */
export const BRIDGE_HANDSHAKE = 'puente';

export const bridgeMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('navigate'), path: z.string().max(200) }),
  z.strictObject({ type: z.literal('select'), elementId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), label: z.string().min(1).max(120) }),
]);
export type BridgeMessage = z.infer<typeof bridgeMessageSchema>;

export interface SelectedElement {
  readonly elementId: string;
  readonly label: string;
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
