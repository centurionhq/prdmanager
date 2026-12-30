import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatThread, type ChatThreadProps } from '../../src/components/ChatThread/ChatThread.js';

const parsed = vi.hoisted(() => vi.fn());
vi.mock('../../src/components/MarkdownPreview', () => ({
  MarkdownPreview: ({ body }: { body: string }) => {
    parsed(body);
    return <p>{body}</p>;
  },
}));

describe('ChatThread redraws only what changed (WO-1245)', () => {
  it('does not parse a message again when the screen around it redraws', () => {
    const first = { kind: 'agent', id: 'm1', text: 'uno' } as const;
    const props: ChatThreadProps = { items: [first], busy: false, elapsedMs: 0, reasoningChars: 0, finishReason: null, error: null };
    const { rerender } = render(<ChatThread {...props} />);

    rerender(<ChatThread {...props} />);
    expect(parsed).toHaveBeenCalledTimes(1);

    rerender(<ChatThread {...props} items={[first, { kind: 'agent', id: 'm2', text: 'dos' }]} />);
    expect(parsed.mock.calls).toEqual([['uno'], ['dos']]);
  });
});
