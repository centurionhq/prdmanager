import { describe, expect, test } from 'vitest';
import {
  DESIGN_LIMITS,
  designJobSchema,
  designJobStatusSchema,
  designKindSchema,
  designPathSchema,
  designProjectSchema,
  designRevisionSchema,
  isDesignJobFinished,
} from '../../src/index.js';

describe('design contracts (SDD-141, WO-918)', () => {
  test('offers exactly the kinds of R4.2', () => {
    expect(designKindSchema.options).toEqual(['web_prototype', 'mobile_app', 'wireframe', 'dashboard', 'landing', 'document', 'deck', 'graphic', 'email']);
  });

  test('limits a design to 50 files, 1 MB each and 5 MB in all', () => {
    expect(DESIGN_LIMITS).toMatchObject({ maxFiles: 50, maxFileBytes: 1024 * 1024, maxTotalBytes: 5 * 1024 * 1024 });
  });

  test.each(['index.html', 'css/site.css', 'screens/mobile/login-v2.html', 'img/logo.svg', 'notes.md', 'data.json'])('accepts the path %s', (path) => {
    expect(designPathSchema.safeParse(path).success).toBe(true);
  });

  test.each([
    '', '/index.html', '../index.html', 'a/../b.html', './a.html', 'a//b.html', 'a\\b.html', '.env', '.git/config.json', 'a/.hidden.css',
    'index.html/', 'index', 'script.js', 'app.php', 'image.png', 'a b.html', 'ñ.html', 'a.html\0', `${'a'.repeat(200)}.html`, 'a/b/c/d/e/f/g/h.html', 'C:/x.html', 'INDEX.HTML',
  ])('refuses the path %j', (path) => {
    expect(designPathSchema.safeParse(path).success).toBe(false);
  });

  const project = { id: 'd1', title: 'Onboarding', kind: 'web_prototype', documentId: null, docId: null, sectionAnchor: null, revision: 0, createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z' };

  test('a design may have no document', () => {
    expect(designProjectSchema.parse(project)).toEqual(project);
    expect(designProjectSchema.safeParse({ ...project, kind: 'video' }).success).toBe(false);
  });

  test('a revision says who made it and lists its files', () => {
    const revision = { number: 1, origin: 'agent', summary: 'first', createdBy: 'u1', createdAt: project.createdAt, files: [{ path: 'index.html', version: 1, bytes: 10 }] };
    expect(designRevisionSchema.parse(revision)).toEqual(revision);
    expect(designRevisionSchema.safeParse({ ...revision, origin: 'script' }).success).toBe(false);
  });

  test('job states, and which of them are final', () => {
    expect(designJobStatusSchema.options).toEqual(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
    expect(designJobStatusSchema.options.filter(isDesignJobFinished)).toEqual(['succeeded', 'failed', 'cancelled']);
    const job = { id: 'j1', designId: 'd1', status: 'queued', attempt: 0, queuePosition: 1, errorCode: null, createdAt: project.createdAt, startedAt: null, finishedAt: null };
    expect(designJobSchema.parse(job)).toEqual(job);
  });
});
