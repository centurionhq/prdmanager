/**
 * The cards of what ships with the server (SDD-154 F5-11): our skills, the upstream's that are not offered,
 * the templates and the upstream's prompts. Read once.
 */
import { loadInventory, loadPrompts, loadSkillCatalog, loadTemplates, type Template } from '@prdm/design-content';
import type { CatalogDetail, CatalogEntry } from '@prdm/contracts';

export interface ShippedCatalog {
  cards: () => Promise<CatalogDetail[]>;
  template: (id: string) => Promise<Template | null>;
}

const card = (entry: CatalogEntry, note: string, attribution: CatalogDetail['attribution'] = null): CatalogDetail => ({ entry, note, attribution });

/** What an upstream skill that is not offered would need, as the card says it. It grants nothing. */
const NEEDS: Record<string, string[]> = { needs_provider: ['proveedor externo'], needs_code: ['terminal'] };

const readable = (name: string) => `${name[0]!.toUpperCase()}${name.slice(1)}`.replaceAll('-', ' ');

async function load(): Promise<{ cards: CatalogDetail[]; templates: Template[] }> {
  const [skills, inventory, templates, prompts] = await Promise.all([loadSkillCatalog(), loadInventory(), loadTemplates(), loadPrompts()]);
  const cards = [
    ...skills.skills.map((skill) =>
      card(
        { id: skill.id, type: 'skill', name: skill.name, when: skill.when, kinds: skill.kinds, tools: skill.tools, status: skill.status, reason: skill.reason ?? null, origin: skill.origin },
        skill.origin === 'adapted' ? 'Adaptada del origen a las herramientas de Centurion.' : 'Escrita para Centurion.',
      ),
    ),
    ...templates.map((template) =>
      card({ id: template.id, type: 'template', name: template.name, when: template.when, kinds: template.kinds, tools: [], status: 'ready', reason: null, origin: 'adapted' }, 'Ejemplo del origen, saneado: no corre scripts ni pide nada afuera.'),
    ),
    // A skill adapted into one of ours is that card; only what is not offered is listed on its own.
    ...inventory
      .filter((skill) => skill.status !== 'ready')
      .map((skill) => {
        const [root, name] = skill.upstream.split('/') as [string, string];
        return card(
          { id: `${root}-${name}`, type: 'skill', name: readable(name), when: '', kinds: [], tools: NEEDS[skill.status] ?? [], status: skill.status, reason: skill.reason, origin: 'adapted' },
          'Del origen, sin adaptar. No se ofrece al agente.',
        );
      }),
    ...prompts.map((prompt) =>
      card(
        {
          id: prompt.id,
          type: 'prompt',
          name: prompt.name,
          when: '',
          kinds: [],
          tools: [prompt.surface === 'image' ? 'generar imagen' : 'generar video'],
          status: 'needs_provider',
          reason: `No hay un proveedor de ${prompt.surface === 'image' ? 'imágenes' : 'video'} autorizado.`,
          origin: 'adapted',
        },
        `Prompt de ${prompt.surface === 'image' ? 'imagen' : 'video'} del origen, sin adaptar. No se ofrece al agente.`,
        { author: prompt.author, license: prompt.license, source: prompt.source },
      ),
    ),
  ];
  // What can be used first; within that, by name.
  cards.sort((a, b) => Number(b.entry.status === 'ready') - Number(a.entry.status === 'ready') || a.entry.name.localeCompare(b.entry.name, 'es'));
  return { cards, templates };
}

export function createShippedCatalog(): ShippedCatalog {
  let loaded: ReturnType<typeof load> | undefined;
  const read = () => (loaded ??= load());
  return {
    cards: async () => (await read()).cards,
    template: async (id) => (await read()).templates.find((template) => template.id === id) ?? null,
  };
}
