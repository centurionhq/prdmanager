/** WO-1345: a new write of the collaborative state must take the owner lock first. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const SOURCE = join(import.meta.dirname, '../../src');
const WRITE = /\.insert\(schema\.docUpdates\)|\.set\(\{[^}]*\b(workingState|pendingEditablePatch|lastValidation)\b/g;
const GUARD = /await (assertNodeOwnsCollab|lockCollabOwner)\(/g;

test('every file that writes the collaborative state guards each of its writes', () => {
  const files = readdirSync(SOURCE, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
  const counts = files
    .map((file) => ({ file, text: readFileSync(join(SOURCE, file), 'utf8') }))
    .map(({ file, text }) => ({ file, writes: text.match(WRITE)?.length ?? 0, guards: text.match(GUARD)?.length ?? 0 }))
    .filter(({ writes }) => writes > 0);

  expect(counts.length).toBeGreaterThanOrEqual(5);
  expect(counts.filter(({ writes, guards }) => guards < writes)).toEqual([]);
});
