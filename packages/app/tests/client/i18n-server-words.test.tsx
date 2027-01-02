// WO-1384: what the server writes in Spanish is said again from what it names, or generically.
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatThread } from '../../src/components/ChatThread/ChatThread';
import { JobStatus } from '../../src/components/JobStatus/JobStatus';
import { setLocale } from '../../src/i18n/index.js';

const JOB = { id: 'j1', designId: 'd1', status: 'running' as const, attempt: 1, queuePosition: null, errorCode: null, createdAt: '2026-12-28T10:00:00Z', startedAt: null, finishedAt: null };

function job(label: string) {
  const handlers = { onCancel: vi.fn(), onRetry: vi.fn(), onDismiss: vi.fn(), onSettle: vi.fn() };
  return <JobStatus title="Panel" job={{ ...JOB, progress: { step: 2, total: 4, label } }} {...handlers} />;
}

describe('server words in another language', () => {
  it('keeps the path of a known progress label', () => {
    setLocale('en');
    render(job('Escribiendo panel.html (cambio 2)'));
    expect(screen.getByText(/Writing panel\.html \(change 2\)/)).toBeTruthy();
  });

  it('says an unknown progress label generically', () => {
    setLocale('en');
    render(job('Algo nuevo'));
    expect(screen.getByText(/Working on it/)).toBeTruthy();
  });

  it('says a model failure in the current language', () => {
    setLocale('en');
    render(<ChatThread items={[]} busy={false} elapsedMs={0} reasoningChars={0} finishReason={null} error={{ code: 'llm_error', message: 'No se pudo completar.' }} />);
    expect(screen.getByRole('alert').textContent).toContain('The model couldn’t finish the reply');
  });
});
