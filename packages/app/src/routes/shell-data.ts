import type { OrganizationSummary, ProjectOverviewDto } from '@prdm/contracts';
import type { AppShellData } from '../components/shell/AppShell.js';
import { projectRoleLabel } from '../lib/role-labels.js';
import { routeShellMessages } from './shell.messages.js';

/** What the project shell draws. `personName` is `null` without a session name or email: named here, in the current language. */
export function shellDataFor(org: OrganizationSummary, project: ProjectOverviewDto, personName: string | null): AppShellData {
  return {
    orgSlug: org.slug,
    projectSlug: project.slug,
    orgName: org.name,
    projectName: project.name,
    personName: personName ?? routeShellMessages().you,
    personRole: projectRoleLabel(project.myRole),
    driftErrorCount: project.driftErrors,
  };
}
