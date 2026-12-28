/**
 * A long document read in parts (SDD-144, WO-974): an index of its headings, and any of those sections,
 * paginated, keeping the line numbers of the whole body.
 */

import { AgentToolError } from './context.js';

/** Room left under the tools' output cap for the index, the fields and the JSON escaping. */
export const PAGE_MAX_BYTES = 12 * 1024;

export interface Section {
  section: number;
  heading: string;
  fromLine: number;
  toLine: number;
}

const HEADING = /^#{1,6}\s/;
const CODE_FENCE = /^\s*(```|~~~)/;

export function indexSections(lines: readonly string[]): Section[] {
  const starts: { heading: string; line: number }[] = [];
  let inCode = false;
  lines.forEach((text, index) => {
    if (CODE_FENCE.test(text)) inCode = !inCode;
    else if (!inCode && HEADING.test(text)) starts.push({ heading: text.trim().slice(0, 120), line: index + 1 });
  });
  if (starts.length === 0 || starts[0]!.line > 1) starts.unshift({ heading: '(start)', line: 1 });
  return starts.map(({ heading, line }, index) => ({ section: index + 1, heading, fromLine: line, toLine: (starts[index + 1]?.line ?? lines.length + 1) - 1 }));
}

/** Splits numbered lines into pages; a line longer than a page is cut into pieces that keep its number. */
export function paginate(lines: readonly { number: number; text: string }[], maxBytes: number = PAGE_MAX_BYTES): string[] {
  const pages: string[] = [];
  let page: string[] = [];
  let size = 0;
  const flush = () => {
    if (page.length > 0) pages.push(page.join('\n'));
    page = [];
    size = 0;
  };
  for (const { number, text } of lines) {
    const pieceLength = Math.floor(maxBytes / 4);
    for (let start = 0; start === 0 || start < text.length; start += pieceLength) {
      const rendered = `${number}: ${text.slice(start, start + pieceLength)}`;
      const bytes = Buffer.byteLength(rendered, 'utf8') + 2;
      if (size + bytes > maxBytes) flush();
      page.push(rendered);
      size += bytes;
    }
  }
  flush();
  return pages;
}

/** What `read_document` answers: the whole body when it fits, else an index and the part asked for. */
export function documentView(fields: unknown, lines: readonly string[], input: { sections?: number[]; page?: number }) {
  if (lines.join('').length === 0 && lines.length <= 1) return { fields, body: '(empty document)' };

  const numbered = lines.map((text, index) => ({ number: index + 1, text }));
  const index = indexSections(lines);
  const unknown = input.sections?.find((wanted) => wanted > index.length);
  if (unknown) throw new AgentToolError('no_such_section', `section ${unknown} does not exist: there are ${index.length}`);

  const wanted = input.sections ? index.filter((section) => input.sections!.includes(section.section)).flatMap((section) => numbered.slice(section.fromLine - 1, section.toLine)) : numbered;
  const pages = paginate(wanted);
  const page = input.page ?? 1;
  if (page > pages.length) throw new AgentToolError('no_such_page', `page ${page} does not exist: there are ${pages.length}`);
  if (!input.sections && !input.page && pages.length === 1) return { fields, body: pages[0] };

  return {
    fields,
    ...(input.sections ? {} : { sections: index }),
    body: pages[page - 1],
    page,
    pages: pages.length,
    ...(pages.length > page ? { more: `call read_document again with page ${page + 1}, or with sections: [numbers from the index]` } : {}),
  };
}
