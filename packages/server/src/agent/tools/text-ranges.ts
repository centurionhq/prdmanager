/** Locating the text an agent quotes, shared by `propose_edit` and `edit_draft`. */
export interface CharRange {
  from: number;
  to: number;
}

export function findOccurrenceRange(haystack: string, needle: string, occurrence: number): CharRange | null {
  let searchFrom = 0;
  for (let seen = 0; seen <= occurrence; seen += 1) {
    const index = haystack.indexOf(needle, searchFrom);
    if (index === -1) return null;
    if (seen === occurrence) return { from: index, to: index + needle.length };
    searchFrom = index + 1; // allow overlapping occurrences of the same needle to still be found individually
  }
  return null;
}

export function rangesOverlap(a: CharRange, b: CharRange): boolean {
  return a.from < b.to && b.from < a.to;
}
