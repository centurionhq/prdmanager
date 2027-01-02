import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as client from '../../src/api/client.js';
import { LanguageBlock } from '../../src/components/LanguagePicker/LanguageBlock.js';
import { getLocale } from '../../src/i18n/index.js';

describe('LanguageBlock with a session', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('says that the account could not be saved, keeps the language and reports while it was busy', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'a@example.com', name: 'A' } });
    vi.spyOn(client, 'setLocale').mockRejectedValue(new client.ApiClientError(500, 'unknown', 'boom'));
    const onBusyChange = vi.fn();
    render(<LanguageBlock onBusyChange={onBusyChange} />);

    await userEvent.click(screen.getByRole('button', { name: 'English' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(getLocale()).toBe('es');
    expect(onBusyChange.mock.calls).toEqual([[true], [false]]);
  });
});
