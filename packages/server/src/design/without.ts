/** Removes `open … close` blocks, an unterminated one to the end, as a browser does with comments. */
export function without(text: string, open: string, close: string): string {
  let kept = '';
  let from = 0;
  for (let start = text.indexOf(open); start !== -1; start = text.indexOf(open, from)) {
    kept += text.slice(from, start);
    const end = text.indexOf(close, start + open.length);
    if (end === -1) return kept;
    from = end + close.length;
  }
  return kept + text.slice(from);
}
