import { describe, expect, it } from 'vitest';
import { profileResponseSchema, setLocaleInputSchema } from '../../src/user-profile.js';

describe('the account locale', () => {
  it('accepts the three shipped languages and nothing else', () => {
    for (const locale of ['en', 'zh', 'es']) expect(setLocaleInputSchema.parse({ locale })).toEqual({ locale });
    for (const locale of ['fr', 'EN', '', null, undefined]) expect(setLocaleInputSchema.safeParse({ locale }).success).toBe(false);
  });

  it('is null in the profile of someone who has not chosen one', () => {
    const profile = { handle: null, workProfile: null, locale: null };
    expect(profileResponseSchema.parse(profile)).toEqual(profile);
  });
});
