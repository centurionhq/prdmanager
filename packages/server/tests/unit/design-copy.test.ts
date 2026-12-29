/** WO-963: «Deshacer» never takes off a design that something else already depends on. */
import type { DesignRecord } from '@prdm/db';
import { describe, expect, test, vi } from 'vitest';
import type { ConstruirAccess } from '../../src/api/construir-access.js';
import { discardCopy } from '../../src/design/copy.js';

function setup() {
  const release = vi.fn(async () => {});
  const findRevision = vi.fn(async () => ({ summary: 'Copiado de «Panel», versión 2' }));
  const access = { tenantDb: { designs: { release, findRevision } } } as unknown as ConstruirAccess;
  return { access, release };
}

const copy = { id: 'd2', revision: 1, documentId: null } as DesignRecord;

describe('discardCopy', () => {
  test('takes off an untouched copy', async () => {
    const { access, release } = setup();
    await discardCopy(access, copy);
    expect(release).toHaveBeenCalledWith('d2');
  });

  test('keeps a copy that was already associated with a document', async () => {
    const { access, release } = setup();
    await expect(discardCopy(access, { ...copy, documentId: 'doc-1' })).rejects.toThrow('Sólo se puede deshacer');
    expect(release).not.toHaveBeenCalled();
  });
});
