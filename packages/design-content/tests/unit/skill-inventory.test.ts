/**
 * WO-1024 (SDD-154 F5-03): one card per skill of the pinned upstream, with its status and why, and none
 * `ready` without content of our own.
 */
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { catalogStatusSchema } from '@prdm/contracts';
import { describe, expect, test } from 'vitest';
import { loadSkillCatalog, readContent } from '../../src/catalog.js';
import { UPSTREAM_COMMIT } from '../../src/upstream.js';

const PACKAGE = resolve(import.meta.dirname, '../..');
interface Card {
  upstream: string;
  sha256: string;
  status: string;
  reason: string | null;
  skill: string | null;
}
const inventory = JSON.parse(await readFile(join(PACKAGE, 'skills/index.json'), 'utf8')) as { commit: string; skills: Card[] };

describe('the inventory of upstream skills', () => {
  test('is of the pinned commit, with one card per skill and no more', () => {
    expect(inventory.commit).toBe(UPSTREAM_COMMIT);
    const paths = inventory.skills.map((card) => card.upstream);
    expect(new Set(paths).size).toBe(paths.length);
    // 171 directories of `skills/` and 116 of `design-templates/` hold a SKILL.md at that commit, less the guides.
    expect(paths.filter((path) => path.startsWith('skills/')).length).toBeGreaterThan(160);
    expect(paths.filter((path) => path.startsWith('design-templates/')).length).toBeGreaterThan(110);
  });

  test('every skill copied into upstream/ has its card', async () => {
    const copied = Object.keys(await readContent(join(PACKAGE, 'upstream')))
      .filter((path) => /^(skills|design-templates)\/[^/]+\/SKILL\.md$/.test(path))
      .map((path) => path.replace(/\/SKILL\.md$/, ''));
    const paths = new Set(inventory.skills.map((card) => card.upstream));

    expect(copied.filter((path) => !paths.has(path))).toEqual([]);
  });

  test('every card has a known status, and a reason exactly when it is not ready', () => {
    for (const card of inventory.skills) {
      expect(catalogStatusSchema.safeParse(card.status).success, card.upstream).toBe(true);
      expect(card.status === 'ready', card.upstream).toBe(!card.reason);
      expect(card.sha256, card.upstream).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test('none is ready without a ready skill of our own behind it', async () => {
    const offered = new Set((await loadSkillCatalog()).offered.map((skill) => skill.id));

    expect(inventory.skills.filter((card) => card.status === 'ready' && !offered.has(card.skill ?? ''))).toEqual([]);
  });
});

/** WO-1029 (F5-08): image, audio and video skills are cards, never something the agent can load. */
describe('media skills', () => {
  test('none is in the index the agent sees, ours or the upstream’s', async () => {
    const catalog = await loadSkillCatalog();
    const media = catalog.skills.filter((skill) => skill.status === 'needs_provider').map((skill) => skill.id);
    const upstreamMedia = inventory.skills.filter((card) => card.status === 'needs_provider').map((card) => card.upstream.split('/')[1]!);
    const listed = catalog.index().split('\n').map((line) => line.split(' ')[1]!);

    expect(media).toEqual(expect.arrayContaining(['image-generation', 'video-generation']));
    expect(upstreamMedia).toEqual(expect.arrayContaining(['audio-jingle', 'image-poster', 'video-shortform', 'sora']));
    expect([...media, ...upstreamMedia].filter((id) => listed.includes(id))).toEqual([]);
  });
});
