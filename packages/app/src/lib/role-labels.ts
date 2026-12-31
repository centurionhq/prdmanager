import type { OrgRole, ProjectRole } from '@prdm/contracts';
import { roleMessages } from './role-labels.messages.js';

/** Etiquetas de los roles de proyecto en el idioma actual (SDD-089 D7). `Record<ProjectRole, string>` es
 * deliberado: un rol nuevo rompe el build en vez de mostrar el slug crudo. */
export const PROJECT_ROLE_LABELS: Record<ProjectRole, string> = {
  get admin() {
    return roleMessages().project.admin;
  },
  get editor() {
    return roleMessages().project.editor;
  },
  get developer() {
    return roleMessages().project.developer;
  },
  get commenter() {
    return roleMessages().project.commenter;
  },
  get viewer() {
    return roleMessages().project.viewer;
  },
};

/** Etiquetas de los roles de organización en el idioma actual (SDD-089 D7). */
export const ORG_ROLE_LABELS: Record<OrgRole, string> = {
  get owner() {
    return roleMessages().org.owner;
  },
  get admin() {
    return roleMessages().org.admin;
  },
  get member() {
    return roleMessages().org.member;
  },
};

/** Etiqueta de un rol de proyecto tal como llega de la API (puede ser un slug desconocido o venir
 * vacío): sin rol ⇒ «Sin rol asignado»; un slug que este build no conoce se muestra tal cual. */
export function projectRoleLabel(role: string | undefined): string {
  if (!role) return roleMessages().none;
  return (PROJECT_ROLE_LABELS as Readonly<Record<string, string>>)[role] ?? role;
}

/** Etiqueta de un rol de organización; un slug desconocido se muestra tal cual. */
export function orgRoleLabel(role: string): string {
  return (ORG_ROLE_LABELS as Readonly<Record<string, string>>)[role] ?? role;
}
