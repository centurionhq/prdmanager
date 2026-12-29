/** A scripted designer (WO-940): the turns a fake model needs to deliver one screen from a skill. */
import type { LlmEvent } from '../../src/agent/llm-client.js';
import { calls, says } from './construir.js';

export const SCREEN = `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><title>Tablero</title></head>
<body><main><h1>Órdenes atrasadas</h1><p>[dato pendiente]</p></main></body>
</html>
`;

export const BROKEN_SCREEN = SCREEN.replace('<p>', '<img src="https://example.com/a.png" alt="a"><p>');

export const loadsTheSkill = (): LlmEvent[] =>
  calls(
    { name: 'load_skill', args: { skill: 'web-prototype' } },
    ...['seed.html', 'references/layouts.md', 'references/checklist.md', 'craft/anti-generic.md'].map((path) => ({ name: 'read_skill_file', args: { skill: 'web-prototype', path } })),
  );

export const writes = (content: string, path = 'index.html'): LlmEvent[] => calls({ name: 'create_design_file', args: { path, content } });

/** Skill, screen, done. */
export const delivers = (content = SCREEN): LlmEvent[][] => [loadsTheSkill(), writes(content), says('Listo.')];
