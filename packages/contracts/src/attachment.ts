/**
 * Attaching a file and importing a design from outside (SDD-155; PRD-046 phase 6): the types and sizes
 * admitted, the sources, and why a source can be disabled.
 */
import { deckSlideIdSchema } from './deck.js';
import { z } from 'zod';
import { designPathSchema } from './design.js';

export type AttachmentKind = 'text' | 'pdf' | 'image';

/** By media type. The server decides the type from the content, never from the name or the request (R18.1). */
export const ATTACHMENT_TYPES = {
  'text/plain': 'text',
  'text/markdown': 'text',
  'text/html': 'text',
  'text/csv': 'text',
  'application/json': 'text',
  'application/pdf': 'pdf',
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/webp': 'image',
  'image/gif': 'image',
  'image/svg+xml': 'image',
} as const satisfies Record<string, AttachmentKind>;

export type AttachmentType = keyof typeof ATTACHMENT_TYPES;

const MIB = 1024 * 1024;

export const ATTACHMENT_LIMITS = {
  maxBytes: { text: MIB, image: 5 * MIB, pdf: 10 * MIB },
  maxPerConversation: 20,
  maxBytesPerConversation: 40 * MIB,
  maxBytesPerOrg: 500 * MIB,
  maxNameLength: 200,
} as const;

export function attachmentKindOf(type: string): AttachmentKind | null {
  return Object.hasOwn(ATTACHMENT_TYPES, type) ? ATTACHMENT_TYPES[type as AttachmentType] : null;
}

export function attachmentMaxBytes(kind: AttachmentKind): number {
  return ATTACHMENT_LIMITS.maxBytes[kind];
}

const idSchema = z.string().min(1).max(100);

export const attachmentTypeSchema = z.enum(Object.keys(ATTACHMENT_TYPES) as [AttachmentType, ...AttachmentType[]]);

const isDotSegment = (segment: string) => segment === '.' || segment === '..';

export const attachmentSchema = z
  .object({
    id: idSchema,
    name: z
      .string()
      .min(1)
      .max(ATTACHMENT_LIMITS.maxNameLength)
      .regex(/^[^/\\\p{Cc}]+$/u)
      .refine((name) => !isDotSegment(name), 'a file name'),
    type: attachmentTypeSchema,
    bytes: z.number().int().positive(),
    /** Only of an image; it is all the model is told about one. */
    width: z.number().int().positive().nullable(),
    height: z.number().int().positive().nullable(),
    createdAt: z.string(),
  })
  .refine((file) => file.bytes <= attachmentMaxBytes(ATTACHMENT_TYPES[file.type]), { path: ['bytes'], message: 'the file is too large for its type' });
export type Attachment = z.infer<typeof attachmentSchema>;

export const designImportSourceSchema = z.enum(['url', 'repository', 'capture', 'figma']);
export type DesignImportSource = z.infer<typeof designImportSourceSchema>;

export const designImportDisabledReasonSchema = z.enum(['network_disabled', 'credential_missing']);
export type DesignImportDisabledReason = z.infer<typeof designImportDisabledReasonSchema>;

export const designImportCapabilitySchema = z.discriminatedUnion('available', [
  z.strictObject({ source: designImportSourceSchema, available: z.literal(true) }),
  z.strictObject({ source: designImportSourceSchema, available: z.literal(false), reason: designImportDisabledReasonSchema, message: z.string().min(1).max(500) }),
]);
export type DesignImportCapability = z.infer<typeof designImportCapabilitySchema>;

/** The shape only: where the server may actually connect is decided by its single network access (R18.5). */
const httpsUrlSchema = z
  .url({ protocol: /^https$/ })
  .max(2000)
  .refine((value) => !hasCredentials(value), 'the address must not carry credentials');

function hasCredentials(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.username !== '' || url.password !== '';
}

const repositoryPathSchema = z
  .string()
  .max(300)
  // The importer puts it in an address, where `%2e`, `\`, `?` and `#` would take it elsewhere.
  .refine((path) => !/[\\%?#\p{Cc}]/u.test(path) && path.split('/').every((segment) => segment !== '' && !isDotSegment(segment)), 'a path inside the repository');

const isFigmaUrl = (value: string) => URL.canParse(value) && ['figma.com', 'www.figma.com'].includes(new URL(value).hostname);

export const designImportRequestSchema = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('url'), url: httpsUrlSchema }),
  z.strictObject({
    source: z.literal('repository'),
    repository: z
      .string()
      .max(140)
      .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
      .refine((name) => !name.split('/').some(isDotSegment), 'owner/name'),
    paths: z.array(repositoryPathSchema).min(1).max(30),
  }),
  z.strictObject({ source: z.literal('capture'), attachmentId: idSchema }),
  z.strictObject({ source: z.literal('figma'), fileUrl: httpsUrlSchema.refine(isFigmaUrl, 'a figma.com address') }),
]);
export type DesignImportRequest = z.infer<typeof designImportRequestSchema>;

/** The picture of a marked screen (WO-1074): what was drawn, in the screen's own pixels. */
const point = z.strictObject({ x: z.number().min(-10_000).max(20_000), y: z.number().min(-10_000).max(20_000) });
export const annotationCaptureSchema = z.strictObject({
  designId: z.uuid(),
  path: designPathSchema,
  /** The slide of a deck that was marked. */
  slide: deckSlideIdSchema.optional(),
  width: z.number().int().min(200).max(4_000),
  height: z.number().int().min(100).max(10_000),
  marks: z
    .array(z.strictObject({ number: z.number().int().min(1).max(999), tool: z.enum(['rect', 'arrow', 'text']), from: point, to: point, note: z.string().max(200).optional() }))
    .min(1)
    .max(30),
});
export type AnnotationCapture = z.infer<typeof annotationCaptureSchema>;
