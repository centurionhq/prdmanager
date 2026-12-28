/**
 * WO-466 (SDD-034/PRD-015): a document's markdown without its leading `---` frontmatter block. Deliberately a
 * small local split rather than `@prdm/core`'s parser: `packages/app` doesn't depend on it. A document with no
 * frontmatter (or an unterminated one) is returned whole — never truncated.
 */
export function documentBody(content: string): string {
  if (!content.startsWith('---')) return content;
  const afterOpen = content.indexOf('\n');
  if (afterOpen === -1) return content;
  const close = content.indexOf('\n---', afterOpen);
  if (close === -1) return content;
  const afterClose = content.indexOf('\n', close + 1);
  return afterClose === -1 ? '' : content.slice(afterClose + 1).replace(/^\n+/, '');
}
