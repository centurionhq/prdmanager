/** Server-sent events read off a `fetch` response: frames can be split anywhere between chunks. */
import { ApiClientError, type ApiErrorCode } from './api-client-error.js';
import { apiMessages } from './api.messages.js';

function drainFrames(buffer: string, onData: (data: unknown) => void): string {
  let rest = buffer;
  let separatorIndex: number;
  while ((separatorIndex = rest.indexOf('\n\n')) !== -1) {
    const frame = rest.slice(0, separatorIndex);
    rest = rest.slice(separatorIndex + 2);
    const dataLine = frame.split('\n').find((line) => line.startsWith('data: '));
    if (!dataLine) continue;
    let data: unknown;
    try {
      data = JSON.parse(dataLine.slice('data: '.length));
    } catch {
      // A malformed frame is dropped rather than ending the stream.
      continue;
    }
    onData(data);
  }
  return rest;
}

/** Calls `onData` with each frame's parsed `data:` as it arrives; resolves when the stream ends. */
export async function readSseStream(response: Response, onData: (data: unknown) => void): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) throw new ApiClientError(response.status, 'unknown', 'the agent response had no readable stream body');

  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      throw new ApiClientError(response.status, 'stream_interrupted', apiMessages().codes.stream_interrupted);
    });
    if (done) break;
    buffer = drainFrames(buffer + decoder.decode(value, { stream: true }), onData);
  }
}

/** The error a stream request answered with instead of streaming. */
export async function streamRequestError(response: Response): Promise<ApiClientError> {
  const body: unknown = await response.json().catch(() => undefined);
  const error = (body as { error?: { code?: unknown; message?: unknown } } | undefined)?.error;
  if (error && typeof error.code === 'string') {
    return new ApiClientError(response.status, error.code as ApiErrorCode, typeof error.message === 'string' ? error.message : error.code);
  }
  return new ApiClientError(response.status, 'unknown', `agent request failed with status ${response.status}`);
}
