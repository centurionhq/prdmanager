/**
 * The signed link of a template's example (SDD-154 F5-11), like a design system sample's: who may see which
 * template from which project, for ten minutes. Its key is its own, so no other kind of link stands for it.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { PREVIEW_TOKEN_TTL_MS } from './token.js';

const claimsSchema = z.strictObject({
  org: z.string().min(1),
  project: z.string().min(1),
  template: z.string().min(1).max(100),
  user: z.string().min(1),
  expiresAt: z.number().int(),
});
export type TemplatePreviewClaims = z.infer<typeof claimsSchema>;

const sign = (payload: string, secret: string) => createHmac('sha256', createHmac('sha256', secret).update('prdm:template-preview:v1').digest()).update(payload).digest('base64url');

export function signTemplatePreviewToken(claims: Omit<TemplatePreviewClaims, 'expiresAt'>, secret: string, now = Date.now()): { token: string; expiresAt: number } {
  const expiresAt = now + PREVIEW_TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ ...claims, expiresAt })).toString('base64url');
  return { token: `${payload}.${sign(payload, secret)}`, expiresAt };
}

/** `null` for anything that is not an unexpired token this server signed. */
export function verifyTemplatePreviewToken(token: string, secret: string, now = Date.now()): TemplatePreviewClaims | null {
  const [payload, signature, ...rest] = token.split('.');
  if (!payload || !signature || rest.length > 0) return null;
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const claims = claimsSchema.safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
  return claims.success && claims.data.expiresAt > now ? claims.data : null;
}
