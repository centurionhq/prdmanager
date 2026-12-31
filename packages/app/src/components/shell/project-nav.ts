/**
 * Primary project navigation (SDD-013 §"Shell y router", ported from `design/centurion-factory`'s own
 * `PRIMARY_NAV`): the same six destinations, now built from the real `orgSlug`/`projectSlug` in the URL
 * instead of a hardcoded single-project mock.
 */
import { localizePath } from '../../lib/localized-path.js';
import { shellMessages } from './shell.messages.js';
export interface NavItem {
  readonly to: string;
  readonly label: string;
  readonly shortLabel: string;
  /** Match only the exact path (never a nested route) — same meaning as `NavLink`'s own `end` prop. */
  readonly end: boolean;
}

export function projectBasePath(orgSlug: string, projectSlug: string): string {
  return `/o/${orgSlug}/p/${projectSlug}`;
}

export function buildPrimaryNav(orgSlug: string, projectSlug: string): readonly NavItem[] {
  const base = projectBasePath(orgSlug, projectSlug);
  const { nav } = shellMessages();
  return [
    { to: base, label: nav.planta.label, shortLabel: nav.planta.short, end: true },
    { to: localizePath(`${base}/arbol`), label: nav.tree.label, shortLabel: nav.tree.short, end: false },
    { to: localizePath(`${base}/documents`), label: nav.documents.label, shortLabel: nav.documents.short, end: false },
    { to: localizePath(`${base}/ordenes`), label: nav.orders.label, shortLabel: nav.orders.short, end: false },
    { to: localizePath(`${base}/drift`), label: nav.drift.label, shortLabel: nav.drift.short, end: false },
    { to: localizePath(`${base}/entrada`), label: nav.inbox.label, shortLabel: nav.inbox.short, end: false },
  ];
}

/** Two-letter avatar initials from a display name (e.g. "Ana Ríos" → "AR"), falling back to the first
 * two letters of an email's local part when there's no space-separated name. */
export function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
  return name.slice(0, 2).toUpperCase();
}
