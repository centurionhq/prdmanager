/**
 * The format of a skill (SDD-144 H-13, ADR-014 D5): `SKILL.md`, and for a ready one a seed, its layouts and
 * a P0/P1/P2 checklist. Those three and the shared
 * craft rules against generic design are read before anything is written.
 */
import { catalogStatusSchema, designKindSchema, type CatalogStatus, type DesignKind } from '@prdm/contracts';
import { parseFrontmatter } from './frontmatter.js';

export const SKILL_STATUSES = catalogStatusSchema.options;
export type SkillStatus = CatalogStatus;

export const REQUIRED_SKILL_FILES = ['seed.html', 'references/layouts.md', 'references/checklist.md'];

/** Shared by every skill, so it is not one of its files: what none of its designs may look like. */
export const ANTI_GENERIC_PATH = 'craft/anti-generic.md';

export interface Skill {
  id: string;
  name: string;
  /** One line: when to use it. It is all the agent sees before loading the skill. */
  when: string;
  kinds: DesignKind[];
  /** What it needs to do its work, as the catalog says it. It grants nothing. */
  tools: string[];
  /** `own`, `adapted` from the pinned upstream, or written by a `user` of the organization: data, not rules. */
  origin: 'own' | 'adapted' | 'user';
  status: SkillStatus;
  /** Why it is not offered, when it is not ready. */
  reason?: string;
  instructions: string;
  /** Every file but `SKILL.md`, by path inside the skill. */
  files: ReadonlyMap<string, string>;
  required: string[];
}

export function parseSkill(id: string, files: Record<string, string>): Skill {
  const fail = (problem: string): never => {
    throw new Error(`skill ${id}: ${problem}`);
  };
  const { 'SKILL.md': manifest, ...rest } = files;
  const { fields, body } = parseFrontmatter(`skill ${id}`, manifest ?? fail('no SKILL.md'));
  const status = SKILL_STATUSES.find((known) => known === fields.status) ?? fail(`unknown status ${JSON.stringify(fields.status)}`);
  const kinds = (fields.kinds ?? '')
    .split(',')
    .map((kind) => kind.trim())
    .filter(Boolean)
    .map((kind) => designKindSchema.safeParse(kind).data ?? fail(`unknown kind ${JSON.stringify(kind)}`));
  const name = fields.name || fail('no name');
  const when = fields.when || fail('no description of when to use it');
  const tools = (fields.tools ?? '').split(',').map((tool) => tool.trim()).filter(Boolean);
  const origin = !fields.origin || fields.origin === 'own' ? ('own' as const) : fields.origin === 'adapted' ? ('adapted' as const) : fail(`unknown origin ${JSON.stringify(fields.origin)}`);
  const skill = { id, name, when, kinds, tools, origin, status, instructions: body, files: new Map(Object.entries(rest)) };

  if (status !== 'ready') return { ...skill, reason: fields.reason || fail('not ready and no reason'), required: [] };

  for (const path of REQUIRED_SKILL_FILES) if (!rest[path]) fail(`missing ${path}`);
  const checklist = rest['references/checklist.md']!;
  for (const level of ['P0', 'P1', 'P2']) if (!new RegExp(`^## ${level}\\b`, 'm').test(checklist)) fail(`the checklist has no ${level} section`);
  return { ...skill, required: [...REQUIRED_SKILL_FILES, ANTI_GENERIC_PATH] };
}

/** What one job has read, so that writing can be refused until the required files were. */
export interface ReadingLedger {
  load(skill: Skill): void;
  read(skillId: string, path: string, page: number, pages: number): void;
  /** Why nothing may be written yet, or `null`. */
  blocker(): string | null;
}

export function createReadingLedger(): ReadingLedger {
  const loaded = new Map<string, Skill>();
  const seen = new Map<string, Set<number>>();
  const complete = new Set<string>();
  return {
    load(skill) {
      loaded.set(skill.id, skill);
    },
    read(skillId, path, page, pages) {
      const key = `${skillId}/${path}`;
      const read = seen.get(key) ?? new Set<number>();
      seen.set(key, read.add(page));
      if (read.size >= pages) complete.add(key);
    },
    blocker() {
      if (loaded.size === 0) return 'load a skill with load_skill before writing';
      const unread = [...loaded.values()].flatMap((skill) => skill.required.filter((path) => !complete.has(`${skill.id}/${path}`)).map((path) => `${skill.id}: ${path}`));
      return unread.length > 0 ? `read every page of these with read_skill_file before writing: ${unread.join(', ')}` : null;
    },
  };
}
