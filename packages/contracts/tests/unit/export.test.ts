/** WO-1058: the shapes of exporting a design, attaching a file and importing from outside. */
import { describe, expect, test } from 'vitest';
import {
  ATTACHMENT_LIMITS,
  ATTACHMENT_TYPES,
  attachmentKindOf,
  attachmentMaxBytes,
  attachmentSchema,
  designImportCapabilitySchema,
  designImportRequestSchema,
  exportCapabilitySchema,
  exportFormatSchema,
  exportJobSchema,
  exportNeedsRenderer,
  exportRequestSchema,
  exportStatusSchema,
  isExportFinished,
} from '../../src/index.js';

describe('export contracts', () => {
  test('the formats and states of an export are closed lists', () => {
    expect(exportFormatSchema.options).toEqual(['html', 'zip', 'markdown', 'png', 'pdf', 'pptx', 'react', 'handoff', 'webm']);
    expect(exportStatusSchema.options).toEqual(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'expired']);
    expect(exportStatusSchema.options.filter(isExportFinished)).toEqual(['succeeded', 'failed', 'cancelled', 'expired']);
  });

  test('only the formats drawn by a browser need the isolated renderer', () => {
    expect(exportFormatSchema.options.filter(exportNeedsRenderer)).toEqual(['png', 'pdf', 'pptx', 'webm']);
  });

  test('a disabled format always says why, and an available one gives no reason', () => {
    expect(exportCapabilitySchema.safeParse({ format: 'pdf', available: false, reason: 'isolation_unavailable', message: 'sin aislamiento' }).success).toBe(true);
    expect(exportCapabilitySchema.safeParse({ format: 'html', available: true }).success).toBe(true);
    expect(exportCapabilitySchema.safeParse({ format: 'pdf', available: false }).success).toBe(false);
    expect(exportCapabilitySchema.safeParse({ format: 'pdf', available: false, reason: 'porque sí', message: 'x' }).success).toBe(false);
    expect(exportCapabilitySchema.safeParse({ format: 'html', available: true, reason: 'isolation_unavailable' }).success).toBe(false);
  });

  test('a request names a known format and nothing else; the screen size only goes with an image', () => {
    expect(exportRequestSchema.safeParse({ format: 'png', viewport: 'mobile' }).success).toBe(true);
    expect(exportRequestSchema.safeParse({ format: 'html' }).success).toBe(true);
    expect(exportRequestSchema.safeParse({ format: 'docx' }).success).toBe(false);
    expect(exportRequestSchema.safeParse({ format: 'html', viewport: 'mobile' }).success).toBe(false);
    expect(exportRequestSchema.safeParse({ format: 'html', url: 'https://x.test' }).success).toBe(false);
  });

  test('a job carries its state, when its file expires and what could not be converted', () => {
    const job = {
      id: 'j1',
      designId: 'd1',
      format: 'pptx',
      status: 'succeeded',
      errorCode: null,
      fileName: 'deck.pptx',
      bytes: 10,
      notes: ['un degradado quedó como imagen'],
      createdAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:00:01.000Z',
      expiresAt: '2026-01-02T00:00:00.000Z',
    };
    expect(exportJobSchema.parse(job)).toEqual(job);
    expect(exportJobSchema.safeParse({ ...job, status: 'done' }).success).toBe(false);
    expect(exportJobSchema.safeParse({ ...job, fileName: '../x' }).success).toBe(false);
  });
});

describe('attachment contracts', () => {
  test('the admitted types are text, PDF and images, each with its own size limit', () => {
    expect(Object.keys(ATTACHMENT_TYPES).sort()).toEqual(
      ['application/json', 'application/pdf', 'image/gif', 'image/jpeg', 'image/png', 'image/svg+xml', 'image/webp', 'text/csv', 'text/html', 'text/markdown', 'text/plain'].sort(),
    );
    expect(attachmentKindOf('text/csv')).toBe('text');
    expect(attachmentKindOf('application/pdf')).toBe('pdf');
    expect(attachmentKindOf('image/svg+xml')).toBe('image');
    expect(attachmentKindOf('application/zip')).toBeNull();
    expect(attachmentKindOf('constructor')).toBeNull();
    expect(attachmentMaxBytes('text')).toBe(1024 * 1024);
    expect(attachmentMaxBytes('image')).toBe(5 * 1024 * 1024);
    expect(attachmentMaxBytes('pdf')).toBe(10 * 1024 * 1024);
    expect(ATTACHMENT_LIMITS).toMatchObject({ maxPerConversation: 20, maxBytesPerConversation: 40 * 1024 * 1024, maxBytesPerOrg: 500 * 1024 * 1024 });
  });

  test('an attachment over the limit of its type, or of an unknown type, is refused', () => {
    const file = { id: 'a1', name: 'notas.md', type: 'text/markdown', bytes: 12, width: null, height: null, createdAt: '2026-01-01T00:00:00.000Z' };
    expect(attachmentSchema.parse(file)).toEqual(file);
    expect(attachmentSchema.safeParse({ ...file, bytes: 1024 * 1024 + 1 }).success).toBe(false);
    expect(attachmentSchema.safeParse({ ...file, bytes: 0 }).success).toBe(false);
    expect(attachmentSchema.safeParse({ ...file, type: 'application/msword' }).success).toBe(false);
    expect(attachmentSchema.safeParse({ ...file, name: 'a/b.md' }).success).toBe(false);
    for (const name of ['.', '..']) expect(attachmentSchema.safeParse({ ...file, name }).success, name).toBe(false);
  });
});

describe('design import contracts', () => {
  test('each source takes only its own fields', () => {
    expect(designImportRequestSchema.safeParse({ source: 'url', url: 'https://example.test/a' }).success).toBe(true);
    expect(designImportRequestSchema.safeParse({ source: 'repository', repository: 'acme/web', paths: ['src/styles.css'] }).success).toBe(true);
    expect(designImportRequestSchema.safeParse({ source: 'capture', attachmentId: 'a1' }).success).toBe(true);
    expect(designImportRequestSchema.safeParse({ source: 'figma', fileUrl: 'https://www.figma.com/design/abc/x' }).success).toBe(true);
    for (const bad of [
      { source: 'url', url: 'http://example.test' },
      { source: 'url', url: 'file:///etc/passwd' },
      { source: 'url', url: 'https://user:pass@example.test' },
      { source: 'repository', repository: 'acme/web', paths: ['../secret'] },
      { source: 'repository', repository: 'https://github.com/acme/web', paths: ['a.css'] },
      { source: 'repository', repository: 'acme/web', paths: [] },
      { source: 'repository', repository: '../..', paths: ['a.css'] },
      { source: 'repository', repository: 'acme/..', paths: ['a.css'] },
      { source: 'repository', repository: './web', paths: ['a.css'] },
      { source: 'repository', repository: 'acme/web', paths: ['%2e%2e/x'] },
      { source: 'repository', repository: 'acme/web', paths: ['a\\..\\b'] },
      { source: 'repository', repository: 'acme/web', paths: ['a.css?ref=other'] },
      { source: 'repository', repository: 'acme/web', paths: ['a.css#x'] },
      { source: 'repository', repository: 'acme/web', paths: ['a\nb'] },
      { source: 'figma', fileUrl: 'https://evil.test/design/abc' },
      { source: 'ftp', url: 'https://example.test' },
      { source: 'capture', attachmentId: 'a1', url: 'https://example.test' },
    ]) {
      expect(designImportRequestSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  test('a disabled source says why', () => {
    expect(designImportCapabilitySchema.safeParse({ source: 'url', available: false, reason: 'network_disabled', message: 'sin destinos' }).success).toBe(true);
    expect(designImportCapabilitySchema.safeParse({ source: 'figma', available: false, reason: 'credential_missing', message: 'sin token' }).success).toBe(true);
    expect(designImportCapabilitySchema.safeParse({ source: 'figma', available: false }).success).toBe(false);
  });
});
