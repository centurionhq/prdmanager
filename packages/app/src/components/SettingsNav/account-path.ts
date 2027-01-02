/** The account screens live at the organization level (SDD-089). The query keeps the project one came from, so the
 * Ajustes menu can still offer its sections there (SDD-189). */
export const PROJECT_PARAM = 'proyecto';

export function accountPath(orgSlug: string, screen: 'perfil' | 'tokens-personales', projectSlug?: string): string {
  const path = `/o/${orgSlug}/ajustes/${screen}`;
  return projectSlug ? `${path}?${PROJECT_PARAM}=${encodeURIComponent(projectSlug)}` : path;
}
