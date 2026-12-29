/**
 * Forced verification (ADR-015, WO-975): a turn that wrote and did not check afterwards gets the check run for
 * it, and the model is told what it found before it says anything else.
 */
import { fenceUntrustedContent } from './fence.js';
import type { LlmMessage } from './llm-client.js';

export interface TurnVerification {
  /** The tool that does the same check, when the model calls it itself. */
  readonly checkTool: string;
  /** Runs the check and returns what it found, or `null` when there is nothing to check. */
  run(): Promise<unknown>;
  /** WO-1111: a second reader of what was written, as a note for the model. */
  review?(signal?: AbortSignal): Promise<LlmMessage | null>;
}

export interface VerificationTracker {
  /** Call after every tool that ran. */
  record(tool: { name: string; writes: boolean; ok: boolean }): void;
  /** The note for the model when a write is still unchecked; `null` otherwise. */
  verify(): Promise<LlmMessage | null>;
  /** The review's note after the turn's first write; `null` from then on. */
  review(signal?: AbortSignal): Promise<LlmMessage | null>;
}

const NOTE = 'Verificación automática del servidor, no la escribió la persona: escribiste en el documento y no revisaste qué falta para publicarlo. Este es el resultado; tenelo en cuenta antes de decir que está listo.';

export function trackVerification(verification: TurnVerification | undefined): VerificationTracker {
  let unchecked = false;
  let wrote = false;
  let reviewed = false;
  return {
    record({ name, writes, ok }) {
      if (!ok) return;
      wrote ||= writes;
      if (name === verification?.checkTool) unchecked = false;
      else if (writes) unchecked = true;
    },
    async review(signal) {
      if (!verification?.review || !wrote || reviewed) return null;
      reviewed = true;
      // Like the check: a review that cannot run leaves the turn as it was.
      return verification.review(signal).catch(() => null);
    },
    async verify() {
      if (!verification || !unchecked) return null;
      unchecked = false;
      // A check that cannot run leaves the turn as it was: what was written is already written.
      const found = await verification.run().catch(() => null);
      return found === null ? null : { role: 'user', content: `${NOTE}\n${fenceUntrustedContent('requirements', JSON.stringify(found))}` };
    },
  };
}
