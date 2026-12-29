/**
 * WO-1031 (SDD-154 F5-10): the upstream's image and video prompts are cards that say who wrote them and why
 * they are not offered. Their text is not copied, so nothing can hand it to the agent.
 */
import { describe, expect, test } from 'vitest';
import { loadSkillCatalog } from '../../src/catalog.js';
import { loadPrompts } from '../../src/prompts.js';

const prompts = await loadPrompts();

describe('image and video prompts', () => {
  test('are all listed, with their attribution and without their text', () => {
    expect(prompts.length).toBeGreaterThan(100);
    expect(new Set(prompts.map((prompt) => prompt.id)).size).toBe(prompts.length);
    for (const prompt of prompts) {
      expect(Object.keys(prompt).sort()).toEqual(['author', 'id', 'license', 'name', 'source', 'surface']);
      expect([prompt.name, prompt.author, prompt.license].every(Boolean), prompt.id).toBe(true);
    }
  });

  test('none is a skill the agent is offered', async () => {
    const index = (await loadSkillCatalog()).index();

    expect(prompts.filter((prompt) => index.includes(`- ${prompt.id} `))).toEqual([]);
  });
});
