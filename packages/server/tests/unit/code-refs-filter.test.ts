import { describe, expect, test } from 'vitest';
import { onlyBlueprints } from '../../src/api/project-code-history.js';

const RECORDS = [{ blueprintId: 'SDD-001' }, { blueprintId: 'SDD-002' }, { blueprintId: 'ADR-001' }];

describe('onlyBlueprints (WO-1247)', () => {
  test('keeps the records of the blueprints asked for', () => {
    expect(onlyBlueprints(RECORDS, 'SDD-001,ADR-001')).toEqual([{ blueprintId: 'SDD-001' }, { blueprintId: 'ADR-001' }]);
  });

  test('keeps every record when no blueprint is asked for', () => {
    expect(onlyBlueprints(RECORDS, undefined)).toEqual(RECORDS);
  });
});
