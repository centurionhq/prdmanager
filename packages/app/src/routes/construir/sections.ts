/**
 * The `##` sections of a document body (WO-914). Headings inside fenced code are text, as they are when the
 * Markdown is rendered.
 */
export interface Section {
  /** The heading line as written, without trailing spaces. */
  readonly heading: string;
  readonly title: string;
  /** Which one among the sections with this same heading. */
  readonly occurrence: number;
  readonly content: string;
  /** Offset of the heading line. */
  readonly start: number;
  /** Offsets in the body of `content`; for an empty section, of the blank space where it would go. */
  readonly from: number;
  readonly to: number;
}

export interface SectionEdit {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

const HEADING = /^##[ \t]+(\S.*)$/;
const FENCE = /^ {0,3}(```|~~~)/;

interface Heading {
  readonly line: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
}

function headings(body: string): Heading[] {
  const found: Heading[] = [];
  let fence: string | null = null;
  let start = 0;
  for (const raw of body.split('\n')) {
    const marker = FENCE.exec(raw)?.[1];
    if (marker) fence = fence === null ? marker : fence === marker ? null : fence;
    const line = raw.trimEnd();
    const title = fence === null ? HEADING.exec(line)?.[1] : undefined;
    if (title !== undefined) found.push({ line, title, start, end: start + raw.length });
    start += raw.length + 1;
  }
  return found;
}

export function splitSections(body: string): Section[] {
  const all = headings(body);
  const seen = new Map<string, number>();
  return all.map((heading, index) => {
    const occurrence = seen.get(heading.line) ?? 0;
    seen.set(heading.line, occurrence + 1);
    const limit = all[index + 1]?.start ?? body.length;
    const chunk = body.slice(heading.end, limit);
    const content = chunk.replace(/^\s*\n/, '').trimEnd();
    const from = content === '' ? heading.end : heading.end + chunk.lastIndexOf(content);
    const to = content === '' ? limit : from + content.length;
    return { heading: heading.line, title: heading.title, occurrence, content, start: heading.start, from, to };
  });
}

/** The change that rewrites `opened` with `content`, or `null` if it is no longer as the person saw it. */
export function replaceSection(body: string, opened: Section, content: string): SectionEdit | null {
  const current = splitSections(body).find((section) => section.heading === opened.heading && section.occurrence === opened.occurrence);
  if (!current || current.content !== opened.content) return null;
  const text = content.replace(/^\s*\n/, '').trimEnd();
  if (current.content !== '') return { from: current.from, to: current.to, insert: text };
  const after = current.to < body.length ? '\n\n' : '\n';
  return { from: current.from, to: current.to, insert: `\n\n${text}${after}` };
}
