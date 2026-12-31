import { describe, expect, test } from 'vitest';
import type { DriftIssue, RefreshReport } from '@prdm/core';
import { formatIssues, formatRefreshReport, formatScanErrors } from '../../src/format.js';

function report(overrides: Partial<RefreshReport> = {}): RefreshReport {
  return {
    documents: 3,
    errors: [],
    issues: [],
    governed: [],
    workOrderUpdates: [],
    baselineWritten: true,
    hasBlockingIssues: false,
    ...overrides,
  };
}

describe('formatScanErrors', () => {
  test('renders one marked line per scan error', () => {
    const text = formatScanErrors([{ path: 'docs/x.md', error: 'invalid YAML frontmatter' }]);
    expect(text).toBe('  ✗ docs/x.md: invalid YAML frontmatter');
  });
});

describe('formatIssues', () => {
  test('groups issues by kind and marks severity', () => {
    const issues: DriftIssue[] = [
      { kind: 'broken_link', severity: 'error', nodeId: 'FB-001', target: 'PRD-404', message: 'FB-001 links to missing PRD-404' },
      { kind: 'impacts_warning', severity: 'warning', nodeId: 'SDD-001', message: 'no files matched src/x/**' },
    ];
    const text = formatIssues(issues);
    expect(text).toContain('broken_link:');
    expect(text).toContain('✗ FB-001 -> PRD-404: FB-001 links to missing PRD-404');
    expect(text).toContain('impacts_warning:');
    expect(text).toContain('⚠ SDD-001: no files matched src/x/**');
  });
});

describe('formatRefreshReport', () => {
  test('includes scan errors and issues when present', () => {
    const text = formatRefreshReport(
      report({
        errors: [{ path: 'docs/x.md', error: 'boom' }],
        issues: [{ kind: 'blueprint_changed', severity: 'error', nodeId: 'SDD-001', message: 'SDD-001 changed' }],
      }),
    );
    expect(text).toContain('documents: 3');
    expect(text).toContain('errors: 1');
    expect(text).toContain('✗ docs/x.md: boom');
    expect(text).toContain('blueprint_changed:');
  });

  test('omits the error/issue sections when clean', () => {
    const text = formatRefreshReport(report());
    expect(text).not.toContain('✗');
    expect(text).toContain('issues: 0');
  });
});

