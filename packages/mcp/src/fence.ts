/** Fencing of untrusted text. On its own (`@prdm/mcp/fence`) so a host can use it without loading the MCP SDK. */
import { randomBytes } from 'node:crypto';

const FENCE_SUFFIX_BYTES = 4;

/** Per-request random suffix so an attacker embedding a document/artifact body can never predict (and thus never close) the real fence tag. Exported (WO-129) via `@prdm/mcp/fence` for reuse outside this module. */
export function fenceTag(name: string): string {
  return `${name}_${randomBytes(FENCE_SUFFIX_BYTES).toString('hex')}`;
}

/** Untrusted content (titles, statuses, artifact/feedback bodies) can never forge or close a `<tag>`/`</tag>` fence once `<`/`>` are escaped. Exported (WO-129) via `@prdm/mcp/fence` for reuse outside this module. */
export function escapeFenceChars(text: string): string {
  return text.replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}
