import { renderHook } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../src/api/construir.js';
import { useConversation } from '../../src/routes/construir/use-conversation.js';

afterEach(() => vi.restoreAllMocks());

describe('useConversation — reset', () => {
  it('does not restore the conversation that was dropped before the pending effects ran', () => {
    const read = vi.spyOn(api, 'getConstruirConversation').mockReturnValue(new Promise(() => {}));
    const { result, rerender } = renderHook(
      ({ savedId }: { savedId: string | null }) => {
        const conversation = useConversation('org', 'project', savedId);
        // Runs where a quick click does: after the screen is drawn and before the effects of that drawing.
        useLayoutEffect(() => {
          if (savedId !== null) conversation.reset();
        }, [savedId]);
        return conversation;
      },
      { initialProps: { savedId: null as string | null } },
    );

    rerender({ savedId: 'conv-1' });

    expect(read).not.toHaveBeenCalled();
    expect(result.current.conversationId).toBeNull();
  });
});
