/**
 * The files of the message field (SDD-155; WO-1079). They are held here until there is a conversation, then
 * uploaded with the message: the server decides what each one is from its content, and what it refuses is said.
 * What a design system card reads (CSS, Markdown, JSON, .zip) stays on the field.
 */
import { useEffect, useRef, useState } from 'react';
import { DESIGN_SYSTEM_UPLOAD, type AnnotationCapture } from '@prdm/contracts';
import { ApiClientError } from '../../api/api-client-error.js';
import { listAttachments, requestAnnotationCapture, uploadAttachment, type AttachmentView } from '../../api/attachments.js';
import { errorMessage } from '../../api/error-message.js';
import type { Attachments } from '../../components/ChatComposer/ChatComposer.js';
import { construirMessages } from './construir.messages.js';

export interface Refused {
  readonly name: string;
  readonly reason: string;
}

export interface UseAttachments {
  readonly field: Attachments;
  /** Uploads what has not been; never rejects. */
  readonly upload: (conversationId: string) => Promise<void>;
  /** Attaches the picture of each marked screen; never rejects. */
  readonly capture: (conversationId: string, shots: readonly AnnotationCapture[]) => Promise<void>;
  readonly uploaded: readonly AttachmentView[];
  readonly refused: readonly Refused[];
  /** PDFs that were kept but whose text could not be read. */
  readonly unreadable: readonly string[];
  readonly load: (conversationId: string) => void;
  readonly reset: () => void;
}

const FOR_THE_CARD = /\.(css|md|json|zip)$/i;

function reasonOf(error: unknown, file: File): string {
  const t = construirMessages();
  if (/\.docx?$/i.test(file.name)) return t.noWord;
  if (!(error instanceof ApiClientError)) return errorMessage(error);
  if (error.status === 413) return t.tooBig;
  if (error.status === 409) return t.noMoreFiles;
  if (error.status === 400) return t.badType;
  return errorMessage(error);
}

export function useAttachments(orgSlug: string, projectSlug: string): UseAttachments {
  const [files, setFiles] = useState<readonly File[]>([]);
  const [uploaded, setUploaded] = useState<readonly AttachmentView[]>([]);
  const [refused, setRefused] = useState<readonly Refused[]>([]);
  const [unreadable, setUnreadable] = useState<readonly string[]>([]);
  const sent = useRef(new WeakSet<File>());
  const held = useRef(files);
  held.current = files;
  // Moves on with each change of conversation: what was started before answers to nobody.
  const generation = useRef(0);
  const listed = useRef(0);

  const field: Attachments = {
    files,
    onAdd: (added) => {
      setRefused([]);
      setUnreadable([]);
      setFiles((current) => [...current.filter((file) => !added.some((other) => other.name === file.name)), ...added].slice(-DESIGN_SYSTEM_UPLOAD.maxFiles));
    },
    onRemove: (removed) => setFiles((current) => current.filter((file) => file !== removed)),
  };

  function load(conversationId: string): void {
    const started = generation.current;
    const turn = (listed.current += 1);
    // Only the latest listing of the conversation on screen is shown.
    const show = (list: readonly AttachmentView[]) => {
      if (started === generation.current && turn === listed.current) setUploaded(list);
    };
    listAttachments(orgSlug, projectSlug, conversationId).then(show, () => show([]));
  }

  async function upload(conversationId: string): Promise<void> {
    const started = generation.current;
    const pending = held.current.filter((file) => !sent.current.has(file) && !/\.zip$/i.test(file.name));
    const failed: Refused[] = [];
    const blank: string[] = [];
    // One at a time: the server takes few at once from an organization.
    for (const file of pending) {
      try {
        const attachment = await uploadAttachment(orgSlug, projectSlug, conversationId, file);
        sent.current.add(file);
        if (attachment.type === 'application/pdf' && !attachment.readable) blank.push(attachment.name);
      } catch (error: unknown) {
        failed.push({ name: file.name, reason: reasonOf(error, file) });
      }
      if (started !== generation.current) return;
    }
    setRefused(failed);
    setUnreadable(blank);
    setFiles((current) => current.filter((file) => FOR_THE_CARD.test(file.name) ? !failed.some(({ name }) => name === file.name) : !pending.includes(file)));
    if (pending.length > 0) load(conversationId);
  }

  async function capture(conversationId: string, shots: readonly AnnotationCapture[]): Promise<void> {
    const started = generation.current;
    for (const shot of shots) {
      try {
        await requestAnnotationCapture(orgSlug, projectSlug, conversationId, shot);
      } catch (error: unknown) {
        if (started === generation.current) setRefused((current) => [...current, { name: construirMessages().captureOf(shot.path), reason: errorMessage(error) }]);
      }
      if (started !== generation.current) return;
    }
    if (shots.length > 0) load(conversationId);
  }

  function reset(): void {
    generation.current += 1;
    setFiles([]);
    setUploaded([]);
    setRefused([]);
    setUnreadable([]);
  }

  return { field, upload, capture, uploaded, refused, unreadable, load, reset };
}
