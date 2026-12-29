/**
 * The signed link of what an import card holds (SDD-155; WO-1087), like a design's: who may look at which card
 * of which conversation, for ten minutes. Its key is its own, so no other kind of link can stand for it.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { PREVIEW_TOKEN_TTL_MS } from './token.js';

const claimsSchema = z.strictObject({
  org: z.string().min(1),
  project: z.string().min(1),
  conversation: z.uuid(),
  card: z.string().min(1).max(100),
  user: z.string().min(1),
  expiresAt: z.number().int(),
});
export type ImportPreviewClaims = z.infer<typeof claimsSchema>;

const sign = (payload: string, secret: string) => createHmac('sha256', createHmac('sha256', secret).update('prdm:design-import-preview:v1').digest()).update(payload).digest('base64url');

export function signImportPreviewToken(claims: Omit<ImportPreviewClaims, 'expiresAt'>, secret: string, now = Date.now()): { token: string; expiresAt: number } {
  const expiresAt = now + PREVIEW_TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ ...claims, expiresAt })).toString('base64url');
  return { token: `${payload}.${sign(payload, secret)}`, expiresAt };
}

/** `null` for anything that is not an unexpired token this server signed. */
export function verifyImportPreviewToken(token: string, secret: string, now = Date.now()): ImportPreviewClaims | null {
  const [payload, signature, ...rest] = token.split('.');
  if (!payload || !signature || rest.length > 0) return null;
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const claims = claimsSchema.safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
  return claims.success && claims.data.expiresAt > now ? claims.data : null;
}
