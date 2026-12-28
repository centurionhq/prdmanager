/**
 * A design system's tokens put into a rendered screen (SDD-153, WO-1009): at the end of its head, so that they
 * win over the ones the design declares. The CSS comes from the closed grammar, which cannot close the element.
 */
export function withDesignTokens({ html, at, headEnd }: { html: string; at: number; headEnd: number }, css: string | null): { html: string; at: number } {
  if (!css) return { html, at };
  // The head closes after where the bridge goes, so that offset stands.
  return { html: `${html.slice(0, headEnd)}<style data-cn-tokens="">${css}</style>${html.slice(headEnd)}`, at };
}
