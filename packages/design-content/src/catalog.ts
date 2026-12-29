/**
 * The catalog of skills (SDD-141 F2-16, PRD-046 R15.1-15.2, R14.3): read once from the package's own
 * adapted content. A skill's files are held by name, so no path the model asks for reaches the disk.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseDesignSystem, type DesignSystem } from './design-system.js';
import { parseSkill, type Skill } from './skill.js';

/** `skills/`, `systems/` and `craft/` sit beside both `src/` and `dist/`. */
export const CONTENT_ROOT = resolve(import.meta.dirname, '..');

/** Every file under a directory, by relative path. Links are not followed; a missing directory is empty. */
export async function readContent(dir: string): Promise<Record<string, string>> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const files: Record<string, string> = {};
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isFile()) files[entry.name] = await readFile(join(dir, entry.name), 'utf8');
    if (!entry.isDirectory()) continue;
    for (const [path, content] of Object.entries(await readContent(join(dir, entry.name)))) files[`${entry.name}/${path}`] = content;
  }
  return files;
}

/** The files of each first-level directory of `dir`. */
export async function readFolders(dir: string): Promise<[string, Record<string, string>][]> {
  return inFolders(await readContent(dir));
}

/** Files by relative path, split by their first directory; those in none are left out. */
function inFolders(files: Record<string, string>): [string, Record<string, string>][] {
  const folders = new Map<string, Record<string, string>>();
  for (const [path, content] of Object.entries(files)) {
    const slash = path.indexOf('/');
    if (slash < 0) continue;
    const id = path.slice(0, slash);
    folders.set(id, { ...folders.get(id), [path.slice(slash + 1)]: content });
  }
  return [...folders];
}

/** A folder of `skills/` with no `SKILL.md` groups the skills inside it; a skill keeps its own folder's name. */
async function readSkills(dir: string): Promise<Skill[]> {
  const skills = new Map<string, Skill>();
  for (const [folder, files] of await readFolders(dir)) {
    const grouped = files['SKILL.md'] === undefined;
    for (const [id, own] of grouped ? inFolders(files) : [[folder, files] as const]) {
      if (skills.has(id)) throw new Error(`skill ${id}: two folders of this name`);
      skills.set(id, parseSkill(id, own));
    }
  }
  return [...skills.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export interface SkillCatalog {
  skills: Skill[];
  /** The only ones the agent is offered. */
  offered: Skill[];
  /** One line per offered skill, for the prompt. */
  index(): string;
  get(id: string): Skill | null;
  /** What a skill can read: its own files, then the craft references every skill shares. */
  filesOf(skill: Skill): string[];
  read(skill: Skill, path: string): string | null;
}

export async function loadSkillCatalog(root: string = CONTENT_ROOT): Promise<SkillCatalog> {
  const skills = await readSkills(join(root, 'skills'));
  const craft = new Map(Object.entries(await readContent(join(root, 'craft'))).map(([path, content]) => [`craft/${path}`, content]));
  const offered = skills.filter((skill) => skill.status === 'ready');
  return {
    skills,
    offered,
    index: () => offered.map((skill) => `- ${skill.id} (${skill.kinds.join(', ')}): ${skill.name}. ${skill.when}`).join('\n'),
    get: (id) => skills.find((skill) => skill.id === id) ?? null,
    filesOf: (skill) => [...[...skill.files.keys()].sort(), ...craft.keys()],
    read: (skill, path) => skill.files.get(path) ?? craft.get(path) ?? null,
  };
}

export async function loadDesignSystems(root: string = CONTENT_ROOT): Promise<DesignSystem[]> {
  return (await readFolders(join(root, 'systems'))).map(([id, files]) => parseDesignSystem(id, files));
}
