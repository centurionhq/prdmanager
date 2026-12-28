/** Skill files and components are read in pages that fit a tool result (SDD-141, PRD-046 R14.3). */

export const PAGE_MAX_BYTES = 12 * 1024;

export interface Page {
  content: string;
  page: number;
  pages: number;
}

/** Cuts at line ends where it can; the pages joined are the content. */
function paginate(content: string): string[] {
  const pages: string[] = [''];
  let size = 0;
  const add = (piece: string) => {
    const bytes = Buffer.byteLength(piece, 'utf8');
    if (size + bytes > PAGE_MAX_BYTES && size > 0) {
      pages.push('');
      size = 0;
    }
    pages[pages.length - 1] += piece;
    size += bytes;
  };
  for (const line of content.split(/(?<=\n)/)) {
    if (Buffer.byteLength(line, 'utf8') <= PAGE_MAX_BYTES) add(line);
    // A single line longer than a page is cut into pieces; a code point is at most four bytes.
    else for (let start = 0, points = [...line]; start < points.length; start += PAGE_MAX_BYTES / 4) add(points.slice(start, start + PAGE_MAX_BYTES / 4).join(''));
  }
  return pages;
}

/** `null` when there is no such page. */
export function pageOf(content: string, page: number): Page | null {
  const pages = paginate(content);
  const found = pages[page - 1];
  return found === undefined ? null : { content: found, page, pages: pages.length };
}
