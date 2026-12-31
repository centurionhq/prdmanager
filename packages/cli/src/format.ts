import type { DriftIssue, RefreshReport } from '@prdm/core';

const ISSUE_MARKER: Record<DriftIssue['severity'], string> = { error: '✗', warning: '⚠' };

function groupByKind(issues: DriftIssue[]): Map<string, DriftIssue[]> {
  const groups = new Map<string, DriftIssue[]>();
  for (const issue of issues) groups.set(issue.kind, [...(groups.get(issue.kind) ?? []), issue]);
  return groups;
}

function formatIssue(issue: DriftIssue): string {
  const target = issue.target ? ` -> ${issue.target}` : '';
  return `  ${ISSUE_MARKER[issue.severity]} ${issue.nodeId}${target}: ${issue.message}`;
}

export function formatIssues(issues: DriftIssue[]): string {
  const lines: string[] = [];
  for (const [kind, group] of groupByKind(issues)) {
    lines.push(`${kind}:`);
    for (const issue of group) lines.push(formatIssue(issue));
  }
  return lines.join('\n');
}

export function formatScanErrors(errors: RefreshReport['errors']): string {
  return errors.map((err) => `  ✗ ${err.path}: ${err.error}`).join('\n');
}

export function formatRefreshReport(report: RefreshReport): string {
  const lines = [
    `documents: ${report.documents}`,
    `errors: ${report.errors.length}`,
    `issues: ${report.issues.length}`,
    `workOrderUpdates: ${report.workOrderUpdates.length}`,
    `baselineWritten: ${report.baselineWritten}`,
  ];
  if (report.errors.length > 0) lines.push(formatScanErrors(report.errors));
  if (report.issues.length > 0) lines.push(formatIssues(report.issues));
  return lines.join('\n');
}
