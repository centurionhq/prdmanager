/**
 * Human-readable copy for a Drift issue (SDD-059, WO-625). The raw engine `message` is a stable contract
 * (`packages/core/src/sync/monitor.ts`) and the issue `id` is derived from it server-side
 * (`packages/server/src/api/project-drift-issues.ts:59`), so it is never rewritten — this module only turns
 * it into copy in the current locale at render time. Pure and React-free, same convention as `drift-groups.ts`, from
 * which it borrows `splitMessage`/`MessageToken` so ids and paths keep rendering in monospace.
 */
import type { DriftIssueDto } from '@prdm/contracts';
import { driftIssueMessages, localizedRecord } from './drift-issue.messages.js';
import { splitMessage, type MessageToken } from './drift-tokens.js';

/**
 * `GovernedReason` (`packages/core/src/sync/monitor.ts:52`) to the clause appended to a
 * `code_out_of_sync` headline. `unchanged`, `new` and `resolved_by_commit` never describe an
 * `out_of_sync` issue, so they get no entry here and `reasonFromMessage` treats them as unknown.
 */
export const REASON_LABELS = localizedRecord(
  Object.keys(driftIssueMessages().reasons) as Array<keyof ReturnType<typeof driftIssueMessages>['reasons']>,
  (reason) => driftIssueMessages().reasons[reason],
);

// Only the governed-reason enum between parentheses at the very end of the message, e.g. `(code_changed)`.
const REASON_PATTERN = /\(([a-z_]+)\)$/;

/**
 * The reason the engine reported for an issue, or `null` when the message has no trailing enum or carries
 * one this module does not know. Never throws on an unexpected message shape: an unknown format degrades
 * to "no reason", not to a crash.
 */
export function reasonFromMessage(message: string): string | null {
  const match = REASON_PATTERN.exec(message.trim());
  if (!match) return null;
  const reason = match[1];
  if (reason === undefined || !Object.prototype.hasOwnProperty.call(REASON_LABELS, reason)) return null;
  return reason;
}

/** The id a kind's copy names: the attributed blueprint when there is one, else the issue's own node. */
function blueprintOrNode(issue: DriftIssueDto): string {
  return issue.blueprintId ?? issue.nodeId;
}

/**
 * `code_out_of_sync` names the file and, when the engine reported a known reason, why it drifted. With no
 * `target` it avoids mentioning a file it does not have and falls back to the raw message in parentheses —
 * information is never hidden.
 */
function codeOutOfSyncHeadline(issue: DriftIssueDto): string {
  const blueprint = blueprintOrNode(issue);
  const target = issue.target;
  if (target === undefined) {
    return driftIssueMessages().outOfSyncRaw(blueprint, issue.message);
  }
  const base = driftIssueMessages().fileMismatch(target, blueprint);
  const reason = reasonFromMessage(issue.message);
  if (reason === null) return base;
  const label = REASON_LABELS[reason];
  return label === undefined ? base : driftIssueMessages().because(base, label);
}

/** `broken_link` names the dangling target, or falls back to the raw message when there is none. */
function brokenLinkHeadline(issue: DriftIssueDto): string {
  const target = issue.target;
  if (target === undefined) return driftIssueMessages().brokenLinkRaw(issue.nodeId, issue.message);
  return driftIssueMessages().brokenLink(issue.nodeId, target);
}

const SHORT_SHA_LENGTH = 7;

/** `landed_but_open` names the short sha of the commit that already references the open work order. */
function landedButOpenHeadline(issue: DriftIssueDto): string {
  const target = issue.target;
  if (target === undefined || target === '') return driftIssueMessages().landedUnknown;
  return driftIssueMessages().landed(target.slice(0, SHORT_SHA_LENGTH));
}

/**
 * The literals this module wrote itself into the headline and wants rendered in `.id` (SDD-107 D2). Only the
 * short sha of `landed_but_open` qualifies: a bare 7-character hex run cannot be told apart from an ordinary
 * word by pattern, and a pattern that tried would also turn «defaced» into mono on the raw-message fallback.
 */
function monoLiteralsFor(issue: DriftIssueDto): readonly string[] {
  if (issue.kind !== 'landed_but_open') return [];
  const target = issue.target;
  if (target === undefined || target === '') return [];
  return [target.slice(0, SHORT_SHA_LENGTH)];
}

type Messages = ReturnType<typeof driftIssueMessages>;
type Kind = keyof Messages['actions'];

interface KindCopy {
  readonly headline: (issue: DriftIssueDto) => string;
  readonly action: string | null;
}

function kindCopy(kind: Kind, headline: (issue: DriftIssueDto) => string): KindCopy {
  return {
    headline,
    get action() {
      return driftIssueMessages().actions[kind];
    },
  };
}

function namingNode(kind: keyof Messages['headlines']): KindCopy {
  return kindCopy(kind, (issue) => driftIssueMessages().headlines[kind](issue.nodeId));
}

function namingBlueprint(kind: 'impacts_warning' | 'awaiting_ci_report'): KindCopy {
  return kindCopy(kind, (issue) => driftIssueMessages().headlines[kind](blueprintOrNode(issue)));
}

/**
 * One row per `IssueKind` (`packages/core/src/sync/monitor.ts:18`): the headline and the suggested
 * action shown as "Qué hacer:". `headline` always names the real issue values, never a literal placeholder;
 * `action: null` is reserved for the unknown-kind fallback, where there is nothing safe to suggest.
 */
export const KIND_COPY: Readonly<Record<string, KindCopy>> = {
  code_out_of_sync: kindCopy('code_out_of_sync', codeOutOfSyncHeadline),
  blueprint_changed: namingNode('blueprint_changed'),
  feature_changed: namingNode('feature_changed'),
  work_order_out_of_sync: namingNode('work_order_out_of_sync'),
  impacts_warning: namingBlueprint('impacts_warning'),
  awaiting_ci_report: namingBlueprint('awaiting_ci_report'),
  broken_link: kindCopy('broken_link', brokenLinkHeadline),
  invalid_link_target: namingNode('invalid_link_target'),
  deprecated_field: namingNode('deprecated_field'),
  lifecycle_violation: namingNode('lifecycle_violation'),
  status_write_failed: namingNode('status_write_failed'),
  landed_but_open: kindCopy('landed_but_open', landedButOpenHeadline),
  feature_without_blueprint: namingNode('feature_without_blueprint'),
  blueprint_without_feature: namingNode('blueprint_without_feature'),
};

export interface GlossaryTerm {
  readonly term: string;
  readonly tip: string;
}

export interface IssueCopy {
  readonly headline: string;
  readonly tokens: readonly MessageToken[];
  readonly action: string | null;
  readonly glossary: readonly GlossaryTerm[];
}

/**
 * The glossary for one issue: its blueprint id (explaining what a blueprint is) plus, for a kind this
 * module knows, the reason the engine reported with its own explanation. An unknown kind keeps showing the
 * blueprint — never hides information — but claims no reason it cannot interpret.
 */
function glossaryFor(issue: DriftIssueDto, reason: string | null): readonly GlossaryTerm[] {
  const terms: GlossaryTerm[] = [];
  if (issue.blueprintId !== null) terms.push({ term: issue.blueprintId, tip: driftIssueMessages().blueprintTip });
  if (reason !== null) {
    const label = REASON_LABELS[reason];
    if (label !== undefined) terms.push({ term: reason, tip: driftIssueMessages().reasonTip(label) });
  }
  return terms;
}

/**
 * Turns a `DriftIssueDto` into the copy a human reads. An unknown `kind` keeps the raw `message` as the
 * only headline, with no action, so a new engine kind degrades visibly instead of breaking the screen.
 */
export function issueCopy(issue: DriftIssueDto): IssueCopy {
  const copy = KIND_COPY[issue.kind];
  const headline = copy ? copy.headline(issue) : driftIssueMessages().unknownKind(issue.message);
  const action = copy ? copy.action : null;
  return {
    headline,
    tokens: splitMessage(headline, { literals: monoLiteralsFor(issue) }),
    action,
    glossary: glossaryFor(issue, copy ? reasonFromMessage(issue.message) : null),
  };
}
