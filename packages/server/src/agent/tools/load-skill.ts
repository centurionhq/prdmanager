/**
 * `load_skill` and `read_skill_file` (SDD-141 F2-16, PRD-046 R14.3): the agent sees a one-line index of the
 * skills and loads one only when it picks it, reading its files in pages. Only ready skills are offered.
 */
import { z } from 'zod';
import { loadSkillCatalog, pageOf, type Skill, type SkillCatalog } from '@prdm/design-content';
import { AgentToolError, type AgentToolContext } from './context.js';
import { READ_ONLY_DECLARATION, type AgentTool } from './tool.js';

const skillId = z.string().min(1).max(100);
const loadInput = z.object({ skill: skillId.optional() });
const readInput = z.object({ skill: skillId, path: z.string().min(1).max(200), page: z.number().int().positive().optional() });

function offeredSkill(catalog: SkillCatalog, id: string): Skill {
  const skill = catalog.get(id);
  if (!skill) throw new AgentToolError('no_such_skill', `there is no skill ${id}; call load_skill without arguments to see them`);
  if (skill.status !== 'ready') throw new AgentToolError('skill_unavailable', skill.reason ?? 'this skill is not available');
  return skill;
}

export function createSkillTools(catalog: () => Promise<SkillCatalog>): [AgentTool<z.infer<typeof loadInput>>, AgentTool<z.infer<typeof readInput>>] {
  return [
    {
      name: 'load_skill',
      ...READ_ONLY_DECLARATION,
      description: 'Loads a design skill: its instructions, its files and which of them must be read before writing. Without arguments, lists the skills and when to use each.',
      inputSchema: loadInput,
      async execute(ctx: AgentToolContext, input) {
        const skills = await catalog();
        if (input.skill === undefined) return { skills: skills.index() };
        const skill = offeredSkill(skills, input.skill);
        ctx.skillReading?.load(skill);
        return { skill: skill.id, instructions: skill.instructions, files: skills.filesOf(skill), readBeforeWriting: skill.required };
      },
    },
    {
      name: 'read_skill_file',
      ...READ_ONLY_DECLARATION,
      description: 'Reads one file of a design skill, or a craft reference (craft/...), as listed by load_skill. A long file comes in pages.',
      inputSchema: readInput,
      async execute(ctx: AgentToolContext, input) {
        const skills = await catalog();
        const skill = offeredSkill(skills, input.skill);
        const content = skills.read(skill, input.path);
        if (content === null) throw new AgentToolError('no_such_file', `the skill ${skill.id} has no file ${input.path}`);
        const found = pageOf(content, input.page ?? 1);
        if (!found) throw new AgentToolError('no_such_page', `${input.path} has no page ${input.page}`);
        ctx.skillReading?.read(skill.id, input.path, found.page, found.pages);
        const more = found.page < found.pages ? { more: `call read_skill_file again with page ${found.page + 1}` } : {};
        return { path: input.path, ...found, ...more };
      },
    },
  ];
}

let shipped: Promise<SkillCatalog> | undefined;

/** The tools over the package's own catalog, read on first use. A generation job adds them to its set. */
export const [loadSkillTool, readSkillFileTool] = createSkillTools(() => (shipped ??= loadSkillCatalog()));
