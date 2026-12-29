/** What may be logged of a failed write. A database error's message and parameters carry the very content
 * being written, a person's messages and the model's reasoning included. */
export function safeErrorFields(error: unknown): { errorName: string; code?: string; constraint?: string } {
  const source = ((error as { cause?: unknown } | null)?.cause ?? error) as { name?: string; code?: string; constraint?: string } | null;
  return { errorName: source?.name ?? 'unknown', code: source?.code, constraint: source?.constraint };
}
