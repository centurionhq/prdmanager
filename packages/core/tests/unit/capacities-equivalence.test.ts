/**
 * Equivalencia de `computeCapacities` sobre un espejo publicado, leído del disco con `scanDocuments`.
 *
 * El espejo es `fixtures/capacities-mirror`: chico, congelado y versionado (SDD-145). Los literales se derivan a
 * mano de sus documentos y de las reglas documentadas de `computeCapacities`; no se copian de su salida.
 *
 * Ventanas con `now` = 2026-11-22: 7 días = 11-16..11-22, 30 días = 10-24..11-22.
 * Entregada = tiene WOs y todas están `done` con `resolved_by`.
 */
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { computeCapacities, scanDocuments } from '@prdm/core';

const NOW = new Date('2026-11-22T12:00:00Z');
const MIRROR = path.join(import.meta.dirname, 'fixtures', 'capacities-mirror');

const load = async () => {
  const scan = await scanDocuments(MIRROR, []);
  expect(scan.errors).toEqual([]);
  expect(scan.docs).toHaveLength(30);
  return computeCapacities(scan.docs, NOW);
};
const kinds = (counts: { kind: string; total: number }[]) => Object.fromEntries(counts.map((k) => [k.kind, k.total]));

describe('capacities equivalence over a frozen published mirror', () => {
  test('window 7: PRD-001 and FR-001..003; only FR-001 is delivered', async () => {
    const w = (await load()).windows[0]!;
    expect(w.days).toBe(7);
    expect(kinds(w.createdByKind)).toEqual({ PRD: 1, FR: 3, SDD: 3, ADR: 1, WO: 5, BC: 1, FB: 3 });
    expect(w.features).toEqual([
      // PRD-001: WO-001 done, WO-002 pending -> in flight.
      { kind: 'PRD', created: 1, withDesign: 1, withWorkOrders: 1, delivered: 0 },
      // FR-001 delivered; FR-002 has a design and no order; FR-003 has a done order without a commit.
      { kind: 'FR', created: 3, withDesign: 3, withWorkOrders: 2, delivered: 1 },
    ]);
    expect(w.passageExceptions).toBe(1);
  });

  test('window 30: adds PRD-002, FR-004 and both boundary days; nothing older or future', async () => {
    const w = (await load()).windows[1]!;
    expect(w.days).toBe(30);
    expect(kinds(w.createdByKind)).toEqual({ PRD: 2, FR: 4, SDD: 4, ADR: 1, WO: 6, BC: 2, FB: 4 });
    expect(w.features).toEqual([
      { kind: 'PRD', created: 2, withDesign: 1, withWorkOrders: 1, delivered: 0 },
      { kind: 'FR', created: 4, withDesign: 4, withWorkOrders: 3, delivered: 2 },
    ]);
    expect(w.passageExceptions).toBe(1);
  });

  test('feedback: buckets add up to created; pending close counts every age', async () => {
    const [week, month] = (await load()).windows;
    // FB-005 (informs FR-001) and FB-006 (justifies FR-004) are open over delivered work.
    expect(week!.feedback).toEqual({ created: 3, new: 1, triaged: 1, closed: 1, pendingClose: 2 });
    expect(month!.feedback).toEqual({ created: 4, new: 1, triaged: 1, closed: 2, pendingClose: 2 });
  });
});
