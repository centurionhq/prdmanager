/**
 * WO-934 and on (SDD-141 F2-17 to F2-19, PRD-046 R14.11): each adapted skill, driven by a fake model through
 * the real tools, and its seed and layouts judged by the linter against the Centurion design system.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { designKindSchema, type DesignKind } from '@prdm/contracts';
import { CONTENT_ROOT, createReadingLedger, loadDesignSystems, loadSkillCatalog, pageOf, type Skill } from '@prdm/design-content';
import { runAgentLoop, type RunAgentLoopResult } from '../../src/agent/agent-loop.js';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { loadSkillTool, readSkillFileTool } from '../../src/agent/tools/load-skill.js';
import type { AgentToolContext } from '../../src/agent/tools/index.js';
import { colorsIn, lintDesign } from '../../src/design/lint.js';

/** Each skill, the kind it serves and the upstream files it was adapted from. */
const SKILLS: [string, DesignKind, string[]][] = [
  ['web-prototype', 'web_prototype', ['design-templates/web-prototype/SKILL.md', 'design-templates/web-prototype/assets/template.html', 'design-templates/web-prototype/references/checklist.md', 'design-templates/web-prototype/references/layouts.md']],
  ['mobile-app', 'mobile_app', ['design-templates/mobile-app/SKILL.md', 'design-templates/mobile-app/assets/template.html', 'design-templates/mobile-app/references/checklist.md', 'design-templates/mobile-app/references/layouts.md']],
  ['wireframe', 'wireframe', ['design-templates/wireframe-greybox/SKILL.md']],
  ['dashboard', 'dashboard', ['design-templates/dashboard/SKILL.md']],
  ['landing', 'landing', ['design-templates/saas-landing/SKILL.md']],
  ['document', 'document', ['design-templates/digital-eguide/SKILL.md']],
  ['deck', 'deck', ['design-templates/simple-deck/SKILL.md', 'design-templates/simple-deck/assets/template.html', 'design-templates/simple-deck/references/checklist.md', 'design-templates/simple-deck/references/layouts.md']],
  ['graphic', 'graphic', ['design-templates/magazine-poster/SKILL.md']],
  ['email', 'email', ['design-templates/email-marketing/SKILL.md']],
];

test('every kind of design has a skill', () => {
  expect(SKILLS.map(([, kind]) => kind).sort()).toEqual([...designKindSchema.options].sort());
});

const catalog = await loadSkillCatalog();
const centurion = (await loadDesignSystems()).find((system) => system.id === 'centurion')!;

const TOKEN_BLOCK = /\/\* tokens:start[\s\S]*?\/\* tokens:end \*\//;
const withSystem = (html: string) => html.replace(TOKEN_BLOCK, () => centurion.tokens);
const problems = (html: string, system = true) => lintDesign([{ path: 'index.html', content: system ? withSystem(html) : html }], system ? { allowedColors: colorsIn(centurion.tokens) } : {});
const snippets = (skill: Skill) => [...skill.files.get('references/layouts.md')!.matchAll(/```html\n([\s\S]*?)\n```/g)].map((match) => match[1]!);

/** A model that loads the skill, reads every page it must, and answers. */
function reader(skill: Skill): FakeLlmScript {
  const reads = skill.required.flatMap((path) => Array.from({ length: pageOf(catalog.read(skill, path)!, 1)!.pages }, (_, i) => ({ skill: skill.id, path, page: i + 1 })));
  const calls = [{ name: 'load_skill', input: { skill: skill.id } as object }, ...reads.map((input) => ({ name: 'read_skill_file', input }))];
  return [
    [...calls.map((call, i) => ({ type: 'tool_call' as const, toolCall: { id: String(i), name: call.name, argumentsJson: JSON.stringify(call.input) } })), { type: 'done', finishReason: 'tool_calls' }],
    [{ type: 'token', text: 'ok' }, { type: 'done', finishReason: 'stop' }],
  ];
}

describe.each(SKILLS)('the %s skill', (id, kind, sources) => {
  const skill = catalog.get(id)!;

  test('is offered for its kind', () => {
    expect(catalog.offered.map((offered) => offered.id)).toContain(id);
    expect(skill.kinds).toEqual([kind]);
  });

  test('a model can read what it must, and only then may it write', async () => {
    const skillReading = createReadingLedger();
    const toolCtx = { loadSubject: async () => ({ orgRole: 'member', projectRole: 'editor' }), skillReading } as unknown as AgentToolContext;
    const loop = runAgentLoop({ llmClient: createFakeLlmClient(reader(skill)), tools: [loadSkillTool, readSkillFileTool], toolCtx, messages: [{ role: 'user', content: 'Diseñá una pantalla' }] });
    let step = await loop.next();
    while (!step.done) step = await loop.next();
    const results = (step.value as RunAgentLoopResult).newMessages.filter((message) => message.role === 'tool');

    expect(results.length).toBeGreaterThan(skill.required.length);
    expect(results.filter((message) => message.toolOk === false)).toEqual([]);
    expect(skillReading.blocker()).toBeNull();
  });

  test('its seed passes the linter, as shipped and with the Centurion tokens', () => {
    const seed = skill.files.get('seed.html')!;

    expect(seed).toMatch(TOKEN_BLOCK);
    expect(problems(seed, false)).toEqual([]);
    expect(problems(seed)).toEqual([]);
  });

  test('every layout passes too inside the seed, and uses only classes the seed defines', () => {
    const seed = skill.files.get('seed.html')!;
    const layouts = snippets(skill);
    const classes = layouts.flatMap((html) => [...html.matchAll(/class="([^"]+)"/g)].flatMap((match) => match[1]!.split(' ')));

    expect(layouts.length).toBeGreaterThanOrEqual(3);
    expect(problems(seed.replace('</body>', () => `${layouts.join('\n')}\n</body>`))).toEqual([]);
    expect([...new Set(classes)].filter((name) => !new RegExp(`\\.${name}(?![\\w-])`).test(seed))).toEqual([]);
  });

  test('the upstream files it was adapted from are pinned with their sha256', async () => {
    const manifest = JSON.parse(await readFile(join(CONTENT_ROOT, 'UPSTREAM.json'), 'utf8')) as { files: { path: string }[] };

    expect(manifest.files.map((file) => file.path)).toEqual(expect.arrayContaining(sources));
  });
});
