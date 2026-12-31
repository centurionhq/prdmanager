/** Splits issue text into plain and `.id` runs (SDD-013, SDD-107 D2). Pure and React-free. */
export interface MessageToken {
  readonly text: string;
  readonly mono: boolean;
}

export interface SplitMessageOptions {
  /**
   * Exact substrings the caller itself wrote into `message` and wants rendered as `.id` (SDD-107 D2). A
   * commit sha is indistinguishable from any other 7-character hex word by pattern — widening the regex
   * would also turn «defaced» into mono on the raw-message fallback — so whoever writes the sha names it here.
   */
  readonly literals?: readonly string[];
}

// Matches literal ids (WO-310, SDD-012, FR-002…) and repo paths / branch names (contain a "/").
const MONO_TOKEN_PATTERN = /\b[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+|\b[A-Z]{2,4}-\d+\b/g;

interface MonoRange {
  readonly start: number;
  readonly end: number;
}

function literalRanges(message: string, literals: readonly string[]): readonly MonoRange[] {
  const ranges: MonoRange[] = [];
  for (const literal of literals) {
    if (literal === '') continue;
    let at = message.indexOf(literal);
    while (at !== -1) {
      ranges.push({ start: at, end: at + literal.length });
      at = message.indexOf(literal, at + literal.length);
    }
  }
  return ranges;
}

/**
 * Splits an issue message into plain/mono runs so ids, paths and the literals the caller declares render in
 * `.id` type. Ranges are non-overlapping: the first one wins on a tie, the rest stay part of that token.
 */
export function splitMessage(message: string, options: SplitMessageOptions = {}): readonly MessageToken[] {
  const ranges: MonoRange[] = [];
  for (const match of message.matchAll(MONO_TOKEN_PATTERN)) {
    const start = match.index ?? 0;
    ranges.push({ start, end: start + match[0].length });
  }
  ranges.push(...literalRanges(message, options.literals ?? []));
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);

  const tokens: MessageToken[] = [];
  let cursor = 0;

  for (const range of ranges) {
    // A range already covered by the previous token (a literal inside a longer id) is not split again.
    if (range.start < cursor) continue;
    if (range.start > cursor) tokens.push({ text: message.slice(cursor, range.start), mono: false });
    tokens.push({ text: message.slice(range.start, range.end), mono: true });
    cursor = range.end;
  }
  if (cursor < message.length) tokens.push({ text: message.slice(cursor), mono: false });

  return tokens;
}
