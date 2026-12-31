/**
 * The setup a developer has to do, as data (SDD-134/FR-088, screen of SDD-055/PRD-033 R4).
 *
 * One table, not commands spread through JSX: adding or fixing a step is editing one row. Every command is
 * built from the project being looked at and the browser's own origin (the server serves this bundle, so that
 * origin *is* the server's). No block ever carries the token: it is typed where it is not echoed nor saved in
 * the shell history.
 */
import { developerMessages } from './developer.messages.js';
export type SetupStepId = 'credencial' | 'instalar' | 'token' | 'repositorio';

export interface SetupBlock {
  /** Accessible name of the copy block. */
  readonly label: string;
  /** Literal text to copy. */
  readonly text: string;
  /** Said before the block, when the step offers more than one. */
  readonly intro?: string;
}

export interface SetupStep {
  readonly id: SetupStepId;
  readonly title: string;
  readonly body: string;
  readonly blocks: readonly SetupBlock[];
}

export interface SetupTarget {
  readonly orgSlug: string;
  readonly projectSlug: string;
  /** The graph project id (`prj_…`) the plugin reads from the repository's `.prdm.yaml`. */
  readonly projectId: string;
  readonly projectName: string;
  /** Origin of this server, from the browser: `window.location.origin`. */
  readonly origin: string;
}

const PLUGIN = 'centurion@centurion';

/** The marketplace clone first, then the installed copy: neither command does the other's part. */
export const PLUGIN_UPDATE_COMMAND = `claude plugin marketplace update centurion && claude plugin update ${PLUGIN}`;

/** One line on purpose: pasted as several, `read` would take the next line as the token. */
const TOKEN_FROM_TERMINAL = `read -rs CENTURION_TOKEN && printf '{"token":"%s"}' "$CENTURION_TOKEN" | claude plugin configure ${PLUGIN} --values-stdin; unset CENTURION_TOKEN`;

/** `JSON.stringify` gives a valid YAML double-quoted string, whatever the project is called. */
function projectFile({ projectId, projectName, origin, orgSlug, projectSlug }: SetupTarget): string {
  return [
    'version: 2',
    'project:',
    `  id: ${projectId}`,
    `  name: ${JSON.stringify(projectName)}`,
    'remote:',
    `  server: ${origin}`,
    `  org: ${orgSlug}`,
    `  project: ${projectSlug}`,
    '  offline_policy: warn',
  ].join('\n');
}

export function developerSetupSteps(target: SetupTarget): readonly SetupStep[] {
  const { credential, install, token, repository } = developerMessages().steps;
  return [
    {
      id: 'credencial',
      title: credential.title,
      body: credential.body,
      blocks: [],
    },
    {
      id: 'instalar',
      title: install.title,
      body: install.body,
      blocks: [
        {
          label: install.commands,
          text: `claude plugin marketplace add ${target.origin}/plugins/centurion.git\nclaude plugin install ${PLUGIN}`,
        },
      ],
    },
    {
      id: 'token',
      title: token.title,
      body: token.body,
      blocks: [
        { label: token.inside, text: `/plugin configure ${PLUGIN}`, intro: token.insideIntro },
        { label: token.terminal, text: TOKEN_FROM_TERMINAL, intro: token.terminalIntro },
      ],
    },
    {
      id: 'repositorio',
      title: repository.title,
      body: repository.body,
      blocks: [{ label: repository.content, text: projectFile(target) }],
    },
  ];
}
