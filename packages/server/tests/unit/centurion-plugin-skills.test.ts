/**
 * WO-847/848/849: the plugin's skills only say which MCP tools to call and in what order, so what can rot is
 * the names: every tool and argument a skill mentions is checked against the real remote registration.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ARCHIVE_CATEGORIES } from '@prdm/core';
import { REQUIRED_SECTIONS } from '@prdm/core/domain';
import { registerPrdmTools, registerRemoteAuthoringTools, registerRemoteDesignTools, registerRemoteWriteTools, type PrdmDeps, type RemoteDesignsPort, type RemoteWriteAuth } from '@prdm/mcp/lib';
import { describe, expect, it } from 'vitest';

const SKILLS = resolve(import.meta.dirname, '../../../../plugins/centurion/skills');

type Schema = Record<string, { safeParse: (value: unknown) => { success: boolean } }>;

/** What `/mcp/:graphProjectId` registers. Registration never touches deps or auth; only the handlers do. */
function remoteTools(): Map<string, Schema> {
  const tools = new Map<string, Schema>();
  const server = {
    registerTool: (name: string, config: { inputSchema?: Schema }) => tools.set(name, config.inputSchema ?? {}),
    registerResource: () => undefined,
    registerPrompt: () => undefined,
  } as unknown as Parameters<typeof registerPrdmTools>[0];
  registerPrdmTools(server, {} as PrdmDeps, { profile: 'remote' });
  registerRemoteWriteTools(server, {} as PrdmDeps, {} as RemoteWriteAuth);
  registerRemoteAuthoringTools(server, {} as PrdmDeps, {} as RemoteWriteAuth);
  registerRemoteDesignTools(server, {} as RemoteDesignsPort, {} as RemoteWriteAuth);
  return tools;
}

const TOOLS = remoteTools();
const ARGUMENTS = new Set([...TOOLS.values()].flatMap((schema) => Object.keys(schema)));
/** Backticked snake_case words that are neither a tool nor a tool argument: fields, statuses, codes. */
const OTHER_TERMS = new Set(['justified_by', 'impacts_paths', 'in_progress', 'out_of_sync', 'commit_rejected', 'resuelto_sin_commit']);

function skill(name: string) {
  const source = readFileSync(resolve(SKILLS, name, 'SKILL.md'), 'utf8');
  const [, frontmatter = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source) ?? [];
  const calls = [...body.matchAll(/`([a-z_]+)\(([^)`]*)\)`/g)].map(([, tool = '', args = '']) => ({
    tool,
    args: args.split(',').map((arg) => arg.trim()).filter(Boolean),
  }));
  return { frontmatter, body, calls };
}

/** The checks every skill shares; `order` is the sequence in which its tools first appear. */
function describeSkill(name: string, order: string[]): void {
  it('has a name matching its directory and a description that says when to use it', () => {
    const { frontmatter } = skill(name);
    expect(frontmatter).toMatch(new RegExp(`^name: ${name}$`, 'm'));
    expect(frontmatter).toMatch(/^description: .*Usar cuando/m);
  });

  it('calls its tools in the expected order', () => {
    expect([...new Set(skill(name).calls.map((call) => call.tool))]).toEqual(order);
  });

  it('only calls existing tools, with existing arguments and none of the required ones missing', () => {
    for (const { tool, args } of skill(name).calls) {
      const schema = TOOLS.get(tool);
      expect(schema, `tool ${tool}`).toBeDefined();
      expect(Object.keys(schema!), `arguments of ${tool}`).toEqual(expect.arrayContaining(args));
      const required = Object.entries(schema!).filter(([, field]) => !field.safeParse(undefined).success).map(([key]) => key);
      expect(args, `required arguments of ${tool}`).toEqual(expect.arrayContaining(required));
    }
  });

  it('mentions no unknown snake_case identifier', () => {
    const terms = [...skill(name).body.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map(([, term = '']) => term);
    expect(terms.filter((term) => !TOOLS.has(term) && !ARGUMENTS.has(term) && !OTHER_TERMS.has(term))).toEqual([]);
  });

  it('defers the rules to the MCP server instructions', () => {
    expect(skill(name).body).toContain('instrucciones del servidor MCP');
  });
}

describe('centurion plugin: skill new-initiative', () => {
  describeSkill('new-initiative', ['search_nodes', 'get_node', 'submit_feedback', 'create_document', 'publish_document', 'update_document', 'list_work_orders', 'generate_work_orders']);

  it('names the four sections of a Business Case and what a blueprint needs', () => {
    const { body } = skill('new-initiative');
    for (const heading of REQUIRED_SECTIONS.BC) expect(body).toContain(heading);
    for (const term of ['justified_by', 'architects', 'impacts_paths', '## Tareas']) expect(body).toContain(term);
  });
});

describe('centurion plugin: skill implement-wo', () => {
  describeSkill('implement-wo', ['list_work_orders', 'claim_work_order', 'get_work_order_context', 'get_design', 'read_design_file', 'read_design_system', 'list_design_comments']);

  it('asks for the Refs trailer and hands over to close-wo', () => {
    const { body } = skill('implement-wo');
    expect(body).toContain('Refs: WO-');
    expect(body).toContain('`close-wo`');
  });
});

describe('centurion plugin: skill close-wo', () => {
  describeSkill('close-wo', ['list_work_orders', 'claim_work_order', 'read_design_file', 'diff_design', 'complete_work_order', 'archive_work_order']);

  it('compares what was built with the approved screens and reports the differences (WO-1213)', () => {
    expect(skill('close-wo').body).toMatch(/revisión aprobada[\s\S]*diferencias/);
  });

  it('declares the sha of a commit with the Refs trailer', () => {
    const { body } = skill('close-wo');
    expect(body).toContain('Refs: WO-');
    expect(body).toContain('git rev-parse HEAD');
    expect(body).toContain('`commit_rejected`');
  });

  it('lists every cancel category and forbids cancelling when a commit exists', () => {
    const { body } = skill('close-wo');
    for (const category of ARCHIVE_CATEGORIES) expect(body).toContain(`\`${category}\``);
    expect(body).toMatch(/nunca.*cancel.*commit/i);
  });
});
