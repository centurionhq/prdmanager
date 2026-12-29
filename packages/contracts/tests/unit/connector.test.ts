/** WO-1098 (SDD-156): the shapes of data sources and of a design's bindings, without expressions or script. */
import { describe, expect, test } from 'vitest';
import { connectorSchema, createConnectorSchema, DATA_LIMITS, dataFreshness, dataSnapshotSchema, dataSourceKey, parseDataBinding } from '../../src/connector.js';

describe('parseDataBinding', () => {
  test.each([
    ['proyecto:ordenes.abiertas', { source: 'proyecto', field: ['ordenes', 'abiertas'] }],
    ['tickets-soporte:items.0.total', { source: 'tickets-soporte', field: ['items', '0', 'total'] }],
    [' proyecto:total ', { source: 'proyecto', field: ['total'] }],
  ])('reads %s', (text, binding) => {
    expect(parseDataBinding(text)).toEqual(binding);
  });

  test.each([
    'total',
    'proyecto:',
    ':total',
    'proyecto:a+b',
    'proyecto:a()',
    'proyecto:a["b"]',
    'proyecto:__proto__',
    'proyecto:a.constructor',
    'proyecto:prototype.x',
    'Proyecto:total',
    'https://evil.test:x',
    `proyecto:${'a.'.repeat(DATA_LIMITS.maxFieldDepth)}b`,
    `proyecto:${'a'.repeat(300)}`,
  ])('refuses %s', (text) => {
    expect(parseDataBinding(text)).toBeNull();
  });
});

describe('dataFreshness', () => {
  const now = new Date('2026-01-01T12:00:00Z');
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();

  test('is updated within the interval, stale past it, and down when the last try failed', () => {
    expect(dataFreshness({ fetchedAt: ago(30), failed: false, intervalSeconds: 300 }, now)).toBe('updated');
    expect(dataFreshness({ fetchedAt: ago(3 * 3600), failed: false, intervalSeconds: 300 }, now)).toBe('stale');
    expect(dataFreshness({ fetchedAt: ago(30), failed: true, intervalSeconds: 300 }, now)).toBe('down');
    expect(dataFreshness({ fetchedAt: null, failed: false, intervalSeconds: 300 }, now)).toBe('stale');
  });
});

describe('connector shapes', () => {
  const input = { name: 'Tickets de soporte', url: 'https://api.soporte.test/tickets', credential: 'secreto', minIntervalSeconds: 300 };

  test('accepts an https address and names its key from the name', () => {
    expect(createConnectorSchema.parse(input)).toEqual(input);
    expect(dataSourceKey('Métricas: Ventas 2026!')).toBe('metricas-ventas-2026');
    expect(dataSourceKey('***')).toBeNull();
  });

  test.each([
    { ...input, url: 'http://api.soporte.test/tickets' },
    { ...input, url: 'https://user:pass@api.soporte.test/' },
    { ...input, url: 'javascript:alert(1)' },
    { ...input, minIntervalSeconds: 1 },
    { ...input, name: '' },
    { ...input, method: 'POST' },
    { ...input, credential: 'a\r\nX-Other: 1' },
  ])('refuses %o', (bad) => {
    expect(createConnectorSchema.safeParse(bad).success).toBe(false);
  });

  test('what is read back has no field for the credential', () => {
    const read = { id: 'con_1', key: 'tickets', name: 'Tickets', kind: 'http_json', host: 'api.soporte.test', url: input.url, hasCredential: true, minIntervalSeconds: 300, status: 'ok', lastSuccessAt: null, lastFailureAt: null };

    expect(connectorSchema.parse(read)).toEqual(read);
    expect(connectorSchema.safeParse({ ...read, credential: 'x' }).success).toBe(false);
  });

  test('a snapshot says where its numbers come from and whether they are fresh', () => {
    const snapshot = { sources: [{ key: 'proyecto', name: 'Métricas del proyecto', freshness: 'updated', fetchedAt: '2026-01-01T00:00:00.000Z' }] };

    expect(dataSnapshotSchema.parse(snapshot)).toEqual(snapshot);
  });
});
