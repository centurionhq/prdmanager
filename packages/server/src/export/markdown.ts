/**
 * The Markdown export (SDD-155; WO-1065): the document as its published Markdown view, without front matter,
 * followed by the designs that illustrate it.
 */
export interface MarkdownDocument {
  title: string;
  markdown: string;
}

export interface MarkdownDesign {
  title: string;
  kind: string;
  sectionAnchor: string | null;
  revision: number;
  files: readonly string[];
}

const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/;

/** One line of plain text: nothing in it opens a heading, a link, code or a tag. */
const inline = (text: string): string => text.replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>#|]/g, '\\$&');

function entry({ title, kind, sectionAnchor, revision, files }: MarkdownDesign): string {
  const section = sectionAnchor ? `, sección \`${sectionAnchor.replace(/[`\s]+/g, '-')}\`` : '';
  const list = files.length > 0 ? `: ${files.map((file) => `\`${file}\``).join(', ')}` : '';
  return `- ${inline(title)} (${kind}, revisión ${revision}${section})${list}`;
}

export function exportDesignMarkdown(document: MarkdownDocument, designs: readonly MarkdownDesign[]): string {
  const body = document.markdown.replace(FRONT_MATTER, '').trim() || `# ${inline(document.title)}`;
  return `${body}\n\n## Diseños asociados\n\n${designs.map(entry).join('\n')}\n`;
}
