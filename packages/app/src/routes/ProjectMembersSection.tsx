/**
 * The members table + "add member" form on `/o/:orgSlug/p/:projectSlug/settings` (SDD-006 §Permisos,
 * WO-118): a project member is always chosen from the organization's own members (`addProjectMemberInput`
 * takes a `userId`, not an email — there is no separate "invite to a project" flow, only org invitations
 * that may carry project grants, WO-105).
 *
 * WO-363 additions: nobody can remove themselves from the table (`currentUserId`, mirroring the canvas's
 * "No podés quitarte" — the server would reject it anyway via its own last-admin-style checks, this is
 * purely a clearer client-side affordance) and a static "qué puede hacer cada rol" matrix, derived
 * straight from `@prdm/contracts`'s own `can()`/`PERMISSION_MATRIX` rather than a hand-kept copy of it.
 *
 * SDD-056/PRD-036: rebuilt on the design-system pieces against `AjustesMiembros.dc.html`: `SectionHeader` with
 * the primary action, `DataTable`, and the add form in a `Modal`. Same requests, same rules.
 *
 * SDD-062/WO-718 D1: "Quitar" no longer removes anybody directly. It opens the `ConfirmDialog` — which names
 * the person and their role in this project — and the same request runs from the dialog's confirm button. A
 * failed removal stays inside the dialog, because the person is still a member.
 */
import { useState, type FormEvent, type ReactElement } from 'react';
import {
  can,
  PROJECT_ROLES,
  type OrganizationMember,
  type PermissionAction,
  type ProjectMemberDto,
  type ProjectRole,
} from '@prdm/contracts';
import { addProjectMember, removeProjectMember, updateProjectMemberRole } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { Button, ConfirmDialog, DataTable, Modal, SectionHeader, SelectField, type DataTableColumn } from '../components/index.js';
import { FormError } from '../components/FormError.js';
import { projectRoleLabel } from '../lib/role-labels.js';
import { PersonCell } from './miembros/PersonCell.js';
import styles from './ProjectMembersSection.module.css';
import { memberMessages } from './members.messages.js';

/** SDD-006 §Permisos row labels worth surfacing on this screen, in the same order as the canvas's own
 * "Qué puede hacer cada rol" table — a curated subset of `PERMISSION_ACTIONS`, not every row in the SDD. */
const ROLE_MATRIX_ACTIONS = [
  'view',
  'comment',
  'edit_document',
  'publish',
  'claim_work_order',
  'acknowledge_drift',
  'close_feature',
  'manage_members',
] as const satisfies readonly PermissionAction[];

const roleOptions = () => PROJECT_ROLES.map((role) => ({ value: role, label: projectRoleLabel(role) }));

interface MatrixRow {
  readonly label: string;
  readonly action: PermissionAction;
}

const matrixRows = (): readonly MatrixRow[] => ROLE_MATRIX_ACTIONS.map((action) => ({ action, label: memberMessages().actions[action] }));

function matrixColumns(): readonly DataTableColumn<MatrixRow>[] {
  const t = memberMessages();
  return [
    { key: 'action', header: t.action, render: (row) => row.label },
    ...PROJECT_ROLES.map(
      (role): DataTableColumn<MatrixRow> => ({
        key: role,
        header: projectRoleLabel(role),
        align: 'end',
        render: (row) => (can({ projectRole: role }, row.action) ? t.yes : t.no),
      }),
    ),
  ];
}

function RoleMatrix(): ReactElement {
  const t = memberMessages();
  return (
    <section className={styles.matrix} aria-labelledby="role-matrix-title">
      <div className={styles.matrixHeading}>
        <h3 id="role-matrix-title" className={styles.matrixTitle}>
          {t.matrixTitle}
        </h3>
        <p className={styles.matrixHint}>{t.matrixHint}</p>
      </div>
      <DataTable caption={t.matrixTitle} columns={matrixColumns()} rows={matrixRows()} getRowId={(row) => row.action} />
    </section>
  );
}

export function ProjectMembersSection({
  orgSlug,
  projectSlug,
  members,
  orgMembers,
  canManage,
  currentUserId,
  onChanged,
}: {
  orgSlug: string;
  projectSlug: string;
  members: ProjectMemberDto[];
  orgMembers: OrganizationMember[];
  canManage: boolean;
  currentUserId: string | null;
  onChanged: () => void;
}): ReactElement {
  const t = memberMessages();
  const [rowError, setRowError] = useState<string | null>(null);
  const [addUserId, setAddUserId] = useState('');
  const [addRole, setAddRole] = useState<ProjectRole>('viewer');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<ProjectMemberDto | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const candidates = orgMembers.filter((om) => !members.some((m) => m.userId === om.userId));

  async function handleRoleChange(userId: string, role: ProjectRole): Promise<void> {
    setRowError(null);
    try {
      await updateProjectMemberRole(orgSlug, projectSlug, userId, role);
      onChanged();
    } catch (err) {
      setRowError(errorMessage(err));
    }
  }

  /** Same request, same reload as before; it is now called from the dialog's confirm button only. */
  async function handleRemove(target: ProjectMemberDto): Promise<void> {
    setRowError(null);
    setRemoveError(null);
    setRemoving(true);
    try {
      await removeProjectMember(orgSlug, projectSlug, target.userId);
      setRemoveTarget(null);
      onChanged();
    } catch (err) {
      setRemoveError(errorMessage(err));
    } finally {
      setRemoving(false);
    }
  }

  function askRemove(member: ProjectMemberDto): void {
    setRemoveError(null);
    setRemoveTarget(member);
  }

  function cancelRemove(): void {
    setRemoveTarget(null);
    setRemoveError(null);
  }

  async function handleAdd(event: FormEvent): Promise<void> {
    event.preventDefault();
    setAddError(null);
    if (!addUserId) return;

    setAdding(true);
    try {
      await addProjectMember(orgSlug, projectSlug, { userId: addUserId, role: addRole });
      setAddUserId('');
      setAddRole('viewer');
      setDialogOpen(false);
      onChanged();
    } catch (err) {
      setAddError(errorMessage(err));
    } finally {
      setAdding(false);
    }
  }

  const columns: readonly DataTableColumn<ProjectMemberDto>[] = [
    { key: 'person', header: t.person, render: (member) => <PersonCell name={member.name} email={member.email} you={member.userId === currentUserId} />, sortValue: (member) => member.name },
    {
      key: 'role',
      header: t.role,
      render: (member) =>
        canManage ? (
          <SelectField label={t.roleOf(member.email)} hideLabel value={member.role} options={roleOptions()} onChange={(value) => void handleRoleChange(member.userId, value as ProjectRole)} />
        ) : (
          projectRoleLabel(member.role)
        ),
    },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: t.actionsColumn,
            align: 'end' as const,
            render: (member: ProjectMemberDto) =>
              member.userId === currentUserId ? (
                <span className={styles.cannotRemove}>{t.cannotRemoveSelf}</span>
              ) : (
                <Button type="button" variant="destructive" size="sm" aria-label={t.removeNamed(member.email)} onClick={() => askRemove(member)}>
                  {t.remove}
                </Button>
              ),
          },
        ]
      : []),
  ];

  return (
    <div className={styles.screen}>
      <SectionHeader
        title={t.projectTitle}
        subtitle={t.projectSubtitle}
        actions={
          canManage && candidates.length > 0 ? (
            <Button type="button" variant="primary" onClick={() => setDialogOpen(true)}>
              {t.addMember}
            </Button>
          ) : null
        }
      />
      <FormError message={rowError} />
      <DataTable caption={t.projectTitle} columns={columns} rows={members} getRowId={(member) => member.userId} />

      {canManage && candidates.length > 0 ? (
        <Modal open={dialogOpen} title={t.addMember} description={t.addDescription} onClose={() => setDialogOpen(false)}>
          <form className={styles.form} onSubmit={handleAdd} noValidate>
            <SelectField
              label={t.orgMember}
              value={addUserId}
              onChange={setAddUserId}
              options={[{ value: '', label: t.chooseMember }, ...candidates.map((om) => ({ value: om.userId, label: om.email }))]}
            />
            <SelectField label={t.role} value={addRole} onChange={(value) => setAddRole(value as ProjectRole)} options={roleOptions()} />
            <FormError message={addError} />
            <div className={styles.actions}>
              <Button type="button" variant="secondary" onClick={() => setDialogOpen(false)}>
                {t.cancel}
              </Button>
              <Button type="submit" variant="primary" disabled={adding || !addUserId}>
                {t.add}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      <ConfirmDialog
        open={removeTarget !== null}
        title={t.removeFromProject}
        description={t.removeFromProjectDescription}
        resource={removeTarget ? { name: removeTarget.email, meta: projectRoleLabel(removeTarget.role) } : undefined}
        confirmLabel={t.remove}
        busyLabel={t.removing}
        error={removeError}
        pending={removing}
        onConfirm={() => {
          if (removeTarget) void handleRemove(removeTarget);
        }}
        onCancel={cancelRemove}
      />

      <RoleMatrix />
    </div>
  );
}
