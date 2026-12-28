/**
 * A design system's tokens put into a rendered screen (SDD-153, WO-1009): at the end of its head, so that they
 * win over the ones the design declares. The CSS comes from the closed grammar, which cannot close the element.
 */
export function withDesignTokens({ html, at }: { html: string; at: number }, css: string | null): { html: string; at: number } {
  if (!css) return { html, at };
  const found = html.indexOf('</head>');
  const where = found < 0 ? 0 : found;
  const style = `<style data-cn-tokens="">${css}</style>`;
  return { html: `${html.slice(0, where)}${style}${html.slice(where)}`, at: at >= where ? at + style.length : at };
}
