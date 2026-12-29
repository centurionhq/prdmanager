/**
 * WO-1037 (SDD-154 F5-16): one's own skills and templates are text only, taken whole or not at all, a
 * template is kept sanitized, and all of them are born pending.
 */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { useConstruirServer } from '../helpers/construir.js';

const page = (body: string) => `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>t</title></head><body>${body}</body></html>`;

describe('own content API (WO-1037)', () => {
  const server = useConstruirServer();

  async function setup() {
    const ctx = await server.setup(createFakeLlmClient([]));
    const url = (tail = '') => `${ctx.projectUrl()}/catalog/own${tail}`;
    const post = async (body: unknown, cookie = ctx.editor.cookie) =>
      ctx.app.inject({ method: 'POST', url: url(), payload: body as object, headers: await mutationHeaders(ctx.app, { host: new URL(server.publicUrl).host }, server.publicUrl, cookie) });
    const skill = (files: { path: string; content: string }[], name = 'Checklist') => ({ type: 'skill', name, when: 'Antes de entregar', files });
    return { ...ctx, url, post, skill };
  }

  test('an editor uploads a skill: pending, listed and read as text', async () => {
    const { get, post, skill, url } = await setup();
    const content = '# Checklist\nallowed-tools: publicar, terminal\n';
    const res = await post(skill([{ path: 'SKILL.md', content }]));
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ status: 'pending', version: 1 });
    expect((await get(url())).json()).toMatchObject({ canReview: false, items: [{ name: 'Checklist', status: 'pending', createdByName: expect.any(String) }] });
    expect((await get(url(`/${res.json().id}`))).json().files).toEqual([{ path: 'SKILL.md', content }]);
  });

  test('a binary, an executable or a path that leaves the folder rejects all of it, naming each', async () => {
    const { get, post, skill, url } = await setup();
    const res = await post(skill([{ path: 'SKILL.md', content: 'x' }, { path: 'setup.sh', content: 'rm -rf /' }, { path: '../../.env', content: 'A=1' }, { path: 'logo.png', content: 'PNG\u0000\u0001' }, { path: 'notes.md', content: '#!/bin/sh\n' }]));
    expect(res.statusCode).toBe(400);
    const { message } = res.json().error;
    for (const part of ['setup.sh es ejecutable', '../../.env sale de la carpeta', 'logo.png es binario', 'notes.md es ejecutable']) expect(message).toContain(part);
    expect((await get(url())).json().items).toEqual([]);
  });

  test('size and number of files are bounded', async () => {
    const { post, skill } = await setup();
    expect((await post(skill([{ path: 'SKILL.md', content: 'x'.repeat(65 * 1024) }]))).statusCode).toBe(400);
    expect((await post(skill(Array.from({ length: 11 }, (_, at) => ({ path: `f${at}.md`, content: 'x' }))))).statusCode).toBe(400);
    expect((await post(skill([{ path: 'other.md', content: 'x' }]))).json().error.message).toContain('falta SKILL.md');
    expect((await post(skill([{ path: 'SKILL.md', content: 'x' }], 'dos\nlineas'))).statusCode).toBe(400);
  });

  test('a hostile template is kept without what runs or fetches', async () => {
    const { get, post, url } = await setup();
    const hostile = page('<script>fetch("https://evil.example/x")</script><img src="https://evil.example/p.png" onerror="alert(1)" alt=""><a href="javascript:alert(1)">x</a><iframe src="https://evil.example"></iframe><h1 onclick="x()">Hola</h1>');
    const res = await post({ type: 'template', name: 'Panel', when: 'x', kinds: ['dashboard'], files: [{ path: 'index.html', content: hostile }] });
    expect(res.statusCode).toBe(201);
    const [file] = (await get(url(`/${res.json().id}`))).json().files;
    expect(file.content).toContain('Hola');
    expect(file.content).not.toMatch(/<script|evil\.example|onerror|onclick|javascript:|<iframe/i);
  });

  test('a viewer reads but uploads nothing', async () => {
    const { post, skill, user, get, url } = await setup();
    const viewer = await user({ project: 'viewer' });
    expect((await get(url(), viewer.cookie)).statusCode).toBe(200);
    expect((await post(skill([{ path: 'SKILL.md', content: 'x' }]), viewer.cookie)).statusCode).toBe(403);
  });
});
