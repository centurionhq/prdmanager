/** A stream that breaks mid-way says so: it is not an unexpected error, and the turn may still be running. */
import { describe, expect, it, vi } from 'vitest';
import { readSseStream } from '../../src/api/sse.js';

const failing = (error: unknown): Response =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: 1\n\n'));
      },
      pull(controller) {
        controller.error(error);
      },
    }),
  );

describe('readSseStream on a broken connection', () => {
  it('turns a failed read into a stream_interrupted error', async () => {
    await expect(readSseStream(failing(new TypeError('network error')), vi.fn())).rejects.toMatchObject({
      name: 'ApiClientError',
      code: 'stream_interrupted',
      message: 'Se cortó la conexión con el servidor.',
    });
  });

  it('leaves an abort as it is: the person asked for it', async () => {
    await expect(readSseStream(failing(new DOMException('aborted', 'AbortError')), vi.fn())).rejects.toMatchObject({ name: 'AbortError' });
  });
});
