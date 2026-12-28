/**
 * A design system in two layers (SDD-144 H-13): its rules, tokens and an index of components go in the
 * prompt; a component's markup is read on demand.
 */
import { designSystemDocumentSchema, type DesignSystemDocument } from '@prdm/contracts';
import { parseFrontmatter } from './frontmatter.js';

export interface DesignComponent {
  name: string;
  description: string;
  markup: string;
}

export interface DesignSystem {
  id: string;
  name: string;
  rules: string;
  tokens: string;
  components: DesignComponent[];
  /** The same system in the format a project's systems have (WO-1005). */
  document?: DesignSystemDocument;
}

const DESCRIPTION = /^<!--\s*([^\n]+?)\s*-->/;

export function parseDesignSystem(id: string, files: Record<string, string>): DesignSystem {
  const fail = (problem: string): never => {
    throw new Error(`design system ${id}: ${problem}`);
  };
  const { fields } = parseFrontmatter(`design system ${id}`, files['system.md'] ?? fail('no system.md'));
  const components = Object.entries(files)
    .filter(([path]) => path.startsWith('components/'))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, markup]) => ({
      name: path.slice('components/'.length).replace(/\.html$/, ''),
      description: DESCRIPTION.exec(markup)?.[1] ?? fail(`${path} does not start with a comment that describes it`),
      markup,
    }));
  const system = { id, name: fields.name || fail('no name'), rules: files['RULES.md'] || fail('no RULES.md'), tokens: files['tokens.css'] || fail('no tokens.css'), components };
  const document = files['document.json'];
  return document ? { ...system, document: designSystemDocumentSchema.parse(JSON.parse(document)) } : system;
}

export function promptLayer(system: DesignSystem): string {
  const index = system.components.map((component) => `- ${component.name}: ${component.description}`);
  return [
    `# Design system: ${system.name}`,
    system.rules.trim(),
    '## Tokens\nPut this block in the design and take every color, font, space and radius from it.',
    `\`\`\`css\n${system.tokens.trim()}\n\`\`\``,
    ...(index.length > 0 ? ['## Components\nRead the markup of one with read_design_system before using it.', index.join('\n')] : []),
  ].join('\n\n');
}

/** The markup of a component, or `null` if the system has none of that name. */
export function readComponent(system: DesignSystem, name: string): string | null {
  return system.components.find((component) => component.name === name)?.markup ?? null;
}
