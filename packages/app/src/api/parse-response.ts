/** The frontend and the server deploy separately: an answer is checked, never trusted by type. */
import { ApiClientError } from './api-client-error.js';

interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

export function parseResponse<T>(schema: Schema<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ApiClientError(200, 'unknown', 'the server answered with an unexpected shape');
  return result.data;
}
