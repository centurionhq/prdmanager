/**
 * The signed link of a preview (ADR-013 D7, WO-924): who may see which revision of which design, for ten
 * minutes. It travels in the path, and it is all the listener accepts: that origin has no session.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const PREVIEW_TOKEN_TTL_MS = 10 * 60 * 1000;

const claimsSchema = z.strictObject({
  org: z.string().min(1),
  project: z.string().min(1),
  design: z.uuid(),
  revision: z.number().int().positive(),
  user: z.string().min(1),
  /** The approved version of that revision (SDD-168): worn with the tokens kept when it was approved. */
  pinned: z.literal(true).optional(),
  expiresAt: z.number().int(),
});
export type PreviewClaims = z.infer<typeof claimsSchema>;

/** A key of its own, so a preview signature can never stand for anything else signed with the server secret. */
const keyFrom = (secret: string) => createHmac('sha256', secret).update('prdm:design-preview:v1').digest();

const sign = (payload: string, secret: string) => createHmac('sha256', keyFrom(secret)).update(payload).digest('base64url');

export function signPreviewToken(claims: Omit<PreviewClaims, 'expiresAt'>, secret: string, now = Date.now()): { token: string; expiresAt: number } {
  const expiresAt = now + PREVIEW_TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ ...claims, expiresAt })).toString('base64url');
  return { token: `${payload}.${sign(payload, secret)}`, expiresAt };
}

/** `null` for anything that is not an unexpired token this server signed. */
export function verifyPreviewToken(token: string, secret: string, now = Date.now()): PreviewClaims | null {
  const [payload, signature, ...rest] = token.split('.');
  if (!payload || !signature || rest.length > 0) return null;
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const claims = claimsSchema.safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
  return claims.success && claims.data.expiresAt > now ? claims.data : null;
}
