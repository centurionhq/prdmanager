import { describe, expect, it } from 'vitest';
import { validationIssueMessage } from '../../src/components/validation-issue-message.js';
import { setLocale } from '../../src/i18n/locale.js';
import { closureCheckDetail } from '../../src/routes/arbol/closure-check-messages.js';

describe('server messages, translated by code (WO-1386)', () => {
  it('rebuilds a validation issue keeping the ids, and wraps the detail of an unknown one', () => {
    setLocale('en');
    expect(validationIssueMessage({ severity: 'error', code: 'broken_link', message: 'JUSTIFIED_BY links to missing BC-002' })).toBe(
      "justified_by points to BC-002, which doesn't exist or isn't published.",
    );
    expect(validationIssueMessage({ severity: 'error', code: 'something_new', message: 'x/y.md' })).toBe('Validation problem: x/y.md');
    setLocale('es');
  });

  it('rebuilds a closure check from its name', () => {
    setLocale('zh');
    expect(closureCheckDetail({ name: 'work_orders_done', ok: false, detail: 'pending work order(s): WO-001, WO-002' }, 'FR-001')).toBe('待处理的工单：WO-001, WO-002');
    setLocale('es');
  });
});
