/**
 * The one menu of Ajustes (SDD-189): «Mi cuenta» first, then «Este proyecto», a sentence per section and the current
 * one marked. The project screens and the two account screens draw the same one.
 *
 * Each project destination is offered by the very permission its own screen gates on (SDD-089 §D6): "Miembros" ⇄
 * `manage_members`, "Tokens de CI" ⇄ `manage_ci_tokens`, "Auditoría" ⇄ `manage_project_settings`; "General" is
 * always there and the account group is never filtered. This only changes what is offered: every screen keeps its
 * own gate.
 */
import type { ReactElement } from 'react';
import { can, type PermissionSubject } from '@prdm/contracts';
import { localizePath } from '../../lib/localized-path.js';
import { projectBasePath } from '../shell/project-nav.js';
import { SubNav, type SubNavGroup, type SubNavItem } from '../SubNav/SubNav.js';
import { accountPath } from './account-path.js';
import { settingsNavMessages } from './settings-nav.messages.js';

export interface SettingsNavProps {
  readonly orgSlug: string;
  /** The project the person is in, or came from. Without it only the account is offered. */
  readonly project?: { readonly slug: string; readonly subject: PermissionSubject } | undefined;
}

type Entry = { readonly name: string; readonly hint: string };

const item = (to: string, entry: Entry): SubNavItem => ({ to: localizePath(to), label: entry.name, description: entry.hint });

export function SettingsNav({ orgSlug, project }: SettingsNavProps): ReactElement {
  const t = settingsNavMessages();
  const groups: SubNavGroup[] = [
    {
      title: t.account,
      items: [
        item(accountPath(orgSlug, 'perfil', project?.slug), t.profile),
        item(accountPath(orgSlug, 'tokens-personales', project?.slug), t.personalTokens),
      ],
    },
  ];

  if (project) {
    const base = `${projectBasePath(orgSlug, project.slug)}/ajustes`;
    const { subject } = project;
    groups.push({
      title: t.project,
      items: [
        item(`${base}/general`, t.general),
        ...(can(subject, 'manage_members') ? [item(`${base}/miembros`, t.members)] : []),
        ...(can(subject, 'manage_ci_tokens') ? [item(`${base}/tokens`, t.ciTokens)] : []),
        ...(can(subject, 'manage_project_settings') ? [item(`${base}/auditoria`, t.audit)] : []),
      ],
    });
  }

  return <SubNav label={t.label} heading={t.label} groups={groups} />;
}
