import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as client from '../../src/api/client.js';
import { LanguagePicker } from '../../src/components/LanguagePicker/LanguagePicker.js';
import { getLocale } from '../../src/i18n/index.js';
import { applyAccountLocale, chooseBrowserLocale, prepareLocale } from '../../src/lib/account-locale.js';

const profile = (locale: 'es' | 'en' | 'zh' | null) => ({ handle: null, workProfile: null, locale });
const session = { user: { id: 'u1', email: 'a@example.com', name: 'A' } };

describe('LanguagePicker', () => {
  it('offers the three languages, marks the current one and reports the chosen one', async () => {
    const onChange = vi.fn();
    render(<LanguagePicker label="Idioma" value="es" onChange={onChange} />);

    expect(screen.getByRole('group', { name: 'Idioma' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Español' }).getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'English' }));
    await userEvent.click(screen.getByRole('button', { name: '中文' }));

    expect(onChange.mock.calls).toEqual([['en'], ['zh']]);
  });
});

describe('the language chosen without a session (WO-1400)', () => {
  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('applies at once and is still there on the next load', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue(null);

    chooseBrowserLocale('zh');
    expect(getLocale()).toBe('zh');
    await prepareLocale();

    expect(getLocale()).toBe('zh');
  });

  it('holds after signing in while the account has no language of its own', async () => {
    chooseBrowserLocale('zh');
    vi.spyOn(client, 'getProfile').mockResolvedValue(profile(null));

    await applyAccountLocale();

    expect(getLocale()).toBe('zh');
  });

  it('gives way to the language of the account', async () => {
    chooseBrowserLocale('zh');
    vi.spyOn(client, 'getSession').mockResolvedValue(session);
    vi.spyOn(client, 'getProfile').mockResolvedValue(profile('es'));

    await applyAccountLocale();
    expect(getLocale()).toBe('es');
    await prepareLocale();
    expect(getLocale()).toBe('es');
  });
});
