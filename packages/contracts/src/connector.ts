/**
 * Live data in a design (SDD-156, PRD-046 R18.4; WO-1098). A design has no script: it names what it wants
 * with `data-cn-bind="source:field.path"`, and the server writes the value in when it serves the preview.
 * A binding is a path of names, never an expression. Sources are read-only and configured by an
 * administrator; a credential goes in and never comes back.
 */
import { z } from 'zod';

export const DATA_LIMITS = {
  maxBindings: 200,
  maxSources: 10,
  maxFieldDepth: 6,
  maxBindingLength: 200,
  maxValueLength: 200,
  maxResponseBytes: 256 * 1024,
  minIntervalSeconds: 60,
  maxIntervalSeconds: 86_400,
  defaultIntervalSeconds: 300,
  maxConnectors: 20,
  maxCredentialLength: 2_000,
} as const;

/** Replaces the element's text. */
export const DATA_BIND_ATTRIBUTE = 'data-cn-bind';
/** `data-cn-bind-<attribute>` replaces that attribute. None of these can hold an address, a style or script. */
export const DATA_BINDABLE_ATTRIBUTES = ['title', 'aria-label', 'alt', 'value', 'max', 'min', 'datetime'] as const;

/** The project's own metrics: no credential and no network. */
export const PROJECT_SOURCE_KEY = 'proyecto';

const SOURCE_KEY = /^[a-z][a-z0-9-]{0,39}$/;
const FIELD_NAME = /^(?:[A-Za-z_][A-Za-z0-9_]{0,63}|[0-9]{1,4})$/;
const FORBIDDEN_NAMES: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor']);

export interface DataBinding {
  source: string;
  field: string[];
}

export function parseDataBinding(text: string): DataBinding | null {
  const trimmed = text.trim();
  if (trimmed.length > DATA_LIMITS.maxBindingLength) return null;
  const at = trimmed.indexOf(':');
  const source = trimmed.slice(0, at);
  const field = trimmed.slice(at + 1).split('.');
  if (at < 0 || !SOURCE_KEY.test(source) || field.length > DATA_LIMITS.maxFieldDepth) return null;
  return field.every((name) => FIELD_NAME.test(name) && !FORBIDDEN_NAMES.has(name)) ? { source, field } : null;
}

/** A source's key from its name; `null` if the name has nothing to make one from. */
export function dataSourceKey(name: string): string | null {
  const key = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return SOURCE_KEY.test(key) ? key : null;
}

export const dataFreshnessSchema = z.enum(['updated', 'stale', 'down']);
export type DataFreshness = z.infer<typeof dataFreshnessSchema>;

export function dataFreshness(state: { fetchedAt: string | null; failed: boolean; intervalSeconds: number }, now: Date = new Date()): DataFreshness {
  if (state.failed) return 'down';
  if (state.fetchedAt === null) return 'stale';
  // One interval of grace past the next refresh before a number is called old.
  return now.getTime() - Date.parse(state.fetchedAt) > state.intervalSeconds * 2000 ? 'stale' : 'updated';
}

const connectorUrlSchema = z
  .string()
  .max(2000)
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
  }, 'an https address without user or fragment');

export const createConnectorSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  url: connectorUrlSchema,
  /** Sent as `Authorization: Bearer`. Only printable ASCII: it goes in a header. */
  credential: z
    .string()
    .max(DATA_LIMITS.maxCredentialLength)
    .regex(/^[\x21-\x7e]+$/)
    .optional(),
  minIntervalSeconds: z.number().int().min(DATA_LIMITS.minIntervalSeconds).max(DATA_LIMITS.maxIntervalSeconds),
});
export type CreateConnectorInput = z.infer<typeof createConnectorSchema>;

export const connectorStatusSchema = z.enum(['ok', 'down', 'unknown']);
export type ConnectorStatus = z.infer<typeof connectorStatusSchema>;

export const connectorSchema = z.strictObject({
  id: z.string().min(1).max(100),
  key: z.string().regex(SOURCE_KEY),
  name: z.string().min(1).max(80),
  kind: z.enum(['internal', 'http_json']),
  host: z.string().max(253).nullable(),
  url: z.string().max(2000).nullable(),
  hasCredential: z.boolean(),
  minIntervalSeconds: z.number().int(),
  status: connectorStatusSchema,
  lastSuccessAt: z.string().nullable(),
  lastFailureAt: z.string().nullable(),
});
export type Connector = z.infer<typeof connectorSchema>;

export const dataSnapshotSchema = z.strictObject({
  sources: z
    .array(z.strictObject({ key: z.string().regex(SOURCE_KEY), name: z.string().max(80), freshness: dataFreshnessSchema, fetchedAt: z.string().nullable() }))
    .max(DATA_LIMITS.maxSources),
  /** When a refresh that asked no source may be tried again. */
  retryAt: z.string().nullable().optional(),
});
export type DataSnapshot = z.infer<typeof dataSnapshotSchema>;
