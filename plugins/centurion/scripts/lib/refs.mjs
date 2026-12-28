/** Same rule as the server's `parseRefs` (packages/core/src/sync/git.ts), so both accept the same commits. */
export function parseRefs(message) {
  return message.split('\n').flatMap((line) => {
    const trimmed = line.trimStart();
    if (trimmed.slice(0, 5).toLowerCase() !== 'refs:') return [];
    return trimmed
      .slice(5)
      .split(/[\s,;]+/)
      .map((token) => token.replace(/[.,;:)]+$/, ''));
  });
}
