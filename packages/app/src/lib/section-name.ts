/** A section anchor as a person reads it: `como-sabremos` is «Como sabremos». */
export function sectionName(anchor: string): string {
  const words = anchor.replace(/^#+\s*/, '').replace(/-/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
