/**
 * WO-933 (SDD-141 F2-16): load_skill and read_skill_file over the catalog, paginated, recording what was
 * read so that writing can be refused until the required files were.
 */
import { describe, expect, test } from 'vitest';
import type { PermissionSubject } from '@prdm/contracts';
import { createReadingLedger, parseSkill, type SkillCatalog } from '@prdm/design-content';
import { createSkillTools } from '../../src/agent/tools/load-skill.js';
import { executeAgentTool, type AgentToolContext } from '../../src/agent/tools/index.js';

const skillMd = (frontmatter: string) => `---\n${frontmatter}\n---\nCompose the seed.\n`;
const web = parseSkill('web', {
  'SKILL.md': skillMd('name: Web\nwhen: One screen\nkinds: web_prototype\nstatus: ready'),
  'seed.html': `<!doctype html>${'<p>línea</p>\n'.repeat(1500)}`,
  'references/layouts.md': '# Layouts',
  'references/checklist.md': '## P0\n## P1\n## P2\n',
});
const video = parseSkill('video', { 'SKILL.md': skillMd('name: Video\nwhen: A clip\nstatus: needs_provider\nreason: No video provider is configured.') });
const catalog: SkillCatalog = {
  skills: [video, web],
  offered: [web],
  index: () => '- web (web_prototype): Web. One screen',
  get: (id) => [video, web].find((skill) => skill.id === id) ?? null,
  filesOf: (skill) => [...skill.files.keys(), 'craft/anti-generic.md'],
  read: (skill, path) => (path === 'craft/anti-generic.md' ? '# Against generic design' : (skill.files.get(path) ?? null)),
};
const tools = createSkillTools(async () => catalog);

const context = (subject: PermissionSubject = { orgRole: 'member', projectRole: 'viewer' }): AgentToolContext => ({ loadSubject: async () => subject, skillReading: createReadingLedger() }) as unknown as AgentToolContext;
const call = async (ctx: AgentToolContext, name: string, input: unknown) => {
  const result = await executeAgentTool(ctx, tools, name, JSON.stringify(input));
  return JSON.parse(result.resultJson) as Record<string, any>;
};

describe('load_skill', () => {
  test('without a skill, answers the short index', async () => {
    expect(await call(context(), 'load_skill', {})).toEqual({ skills: '- web (web_prototype): Web. One screen' });
  });

  test('gives the instructions, the files and what must be read before writing', async () => {
    const ctx = context();

    expect(await call(ctx, 'load_skill', { skill: 'web' })).toEqual({
      skill: 'web',
      instructions: 'Compose the seed.',
      files: ['seed.html', 'references/layouts.md', 'references/checklist.md', 'craft/anti-generic.md'],
      readBeforeWriting: ['seed.html', 'references/layouts.md', 'references/checklist.md', 'craft/anti-generic.md'],
    });
    expect(ctx.skillReading!.blocker()).toContain('seed.html');
  });

  test.each([
    ['video', 'skill_unavailable', 'No video provider is configured.'],
    ['nope', 'no_such_skill', 'nope'],
  ])('refuses %s', async (skill, code, message) => {
    const result = await call(context(), 'load_skill', { skill });

    expect(result.error).toEqual({ code, message: expect.stringContaining(message) });
  });
});

describe('read_skill_file', () => {
  test('pages a long file, and the requirement is met only once every page was read', async () => {
    const ctx = context();
    await call(ctx, 'load_skill', { skill: 'web' });
    const first = await call(ctx, 'read_skill_file', { skill: 'web', path: 'seed.html' });
    await call(ctx, 'read_skill_file', { skill: 'web', path: 'references/layouts.md' });
    await call(ctx, 'read_skill_file', { skill: 'web', path: 'references/checklist.md' });
    await call(ctx, 'read_skill_file', { skill: 'web', path: 'craft/anti-generic.md' });

    expect(first).toMatchObject({ page: 1, pages: 2, more: expect.stringContaining('page 2') });
    expect(ctx.skillReading!.blocker()).toContain('seed.html');

    const second = await call(ctx, 'read_skill_file', { skill: 'web', path: 'seed.html', page: 2 });

    expect(first.content + second.content).toBe(web.files.get('seed.html'));
    expect(second.more).toBeUndefined();
    expect(ctx.skillReading!.blocker()).toBeNull();
  });

  test.each([
    [{ skill: 'web', path: '../SKILL.md' }, 'no_such_file'],
    [{ skill: 'web', path: 'seed.html', page: 9 }, 'no_such_page'],
    [{ skill: 'video', path: 'seed.html' }, 'skill_unavailable'],
  ])('refuses %o', async (input, code) => {
    expect((await call(context(), 'read_skill_file', input)).error.code).toBe(code);
  });

  test('neither tool writes, and both need permission to view', async () => {
    expect(tools.map((tool) => [tool.name, tool.writes, tool.permission])).toEqual([
      ['load_skill', false, 'view'],
      ['read_skill_file', false, 'view'],
    ]);
    const outsider = { orgRole: 'member', projectRole: null } as unknown as PermissionSubject;

    expect((await call(context(outsider), 'load_skill', { skill: 'web' })).error.code).toBe('forbidden');
  });
});
