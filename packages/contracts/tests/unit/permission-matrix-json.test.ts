/** WO-1261: the Rust gateway reads this JSON, so it must say what `can` says. */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { can, PERMISSION_ACTIONS, PROJECT_ROLES } from '../../src/permissions.js';

test('permission-matrix.json matches the matrix of `can`', () => {
  const shared = JSON.parse(readFileSync(new URL('../../permission-matrix.json', import.meta.url), 'utf8')) as Record<string, string[]>;
  const actual = Object.fromEntries(PERMISSION_ACTIONS.map((action) => [action, PROJECT_ROLES.filter((projectRole) => can({ projectRole }, action))]));
  expect(shared).toEqual(actual);
});
