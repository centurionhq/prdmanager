import { describe, expect, it } from 'vitest';
import { setLocale } from '../../src/i18n/locale.js';
import { batchFailureReason } from '../../src/routes/ordenes/batch-failure.js';

describe('batchFailureReason (FB-293)', () => {
  it('explains a known server message in the chosen language, without the raw status', () => {
    setLocale('en');
    const reason = batchFailureReason('cannot claim WO-301: status is in_progress, expected pending or out_of_sync');
    expect(reason).toBe('its status is “In progress”; only pending or out-of-sync orders can be claimed');
  });

  it('gives a generic text for an unknown message', () => {
    setLocale('zh');
    expect(batchFailureReason('connection reset by peer')).toBe('服务器无法执行该操作');
    setLocale('es');
    expect(batchFailureReason('work order WO-9 not found')).toBe('la orden ya no existe');
    expect(batchFailureReason(undefined)).toBe('el servidor no dijo por qué');
  });
});
