/**
 * The setup a developer has to do, as data (SDD-134/FR-088, screen of SDD-055/PRD-033 R4).
 *
 * One table, not commands spread through JSX: adding or fixing a step is editing one row. Every command is
 * built from the project being looked at and the browser's own origin (the server serves this bundle, so that
 * origin *is* the server's). No block ever carries the token: it is typed where it is not echoed nor saved in
 * the shell history.
 */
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
  return [
    {
      id: 'credencial',
      title: 'Crear tu credencial',
      body: 'Una credencial personal tuya, con los permisos mcp:read y mcp:write. No la compartas: es lo que identifica tus cambios.',
      blocks: [],
    },
    {
      id: 'instalar',
      title: 'Instalar el plugin',
      body: 'En una terminal, una sola vez por máquina. Necesitás Claude Code, git y Node. El plugin ya viene apuntando a este servidor, que tiene que usar https, salvo en localhost, 127.0.0.1 o [::1].',
      blocks: [
        {
          label: 'Comandos para instalar el plugin',
          text: `claude plugin marketplace add ${target.origin}/plugins/centurion.git\nclaude plugin install ${PLUGIN}`,
        },
      ],
    },
    {
      id: 'token',
      title: 'Cargar tu credencial en el plugin',
      body: 'Es lo único que hay que configurar. Claude Code la guarda en su almacén de credenciales. Después de guardarla, reiniciá Claude Code para que el plugin la tome.',
      blocks: [
        { label: 'Comando dentro de Claude Code', text: `/plugin configure ${PLUGIN}`, intro: 'Dentro de Claude Code, y pegá la credencial en «Token personal», que no la muestra:' },
        { label: 'Comando para cargarla desde la terminal', text: TOKEN_FROM_TERMINAL, intro: 'O desde bash o zsh: ejecutá la línea, pegá la credencial (no se ve) y apretá Enter.' },
      ],
    },
    {
      id: 'repositorio',
      title: 'Abrir Claude Code en el repositorio',
      body: 'El plugin toma el proyecto del archivo .prdm.yaml del repositorio. Si ya está, no hay nada que hacer; si falta, crealo en la raíz con este contenido y commitealo. Después abrí Claude Code ahí.',
      blocks: [{ label: 'Contenido de .prdm.yaml', text: projectFile(target) }],
    },
  ];
}
