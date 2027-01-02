/**
 * The members table + "add member" form on `/o/:orgSlug/p/:projectSlug/settings` (SDD-006 §Permisos,
 * WO-118): a project member is always chosen from the organization's own members (`addProjectMemberInput`
 * takes a `userId`, not an email — there is no separate "invite to a project" flow, only org invitations
 * that may carry project grants, WO-105).
 *
 * WO-363 additions: nobody can remove themselves from the table (`currentUserId`, mirroring the canvas's
 * "No podés quitarte" — the server would reject it anyway via its own last-admin-style checks, this is
 * purely a clearer client-side affordance) and the "qué puede hacer cada rol" table (`RoleCapabilities`).
 *
 * SDD-190: drawn as the approved Ajustes design: `SettingsHeader` and three numbered cards (people, add a person,
 * what each role can do). The header's action takes you to the add form. Same requests, same rules.
 *
 * SDD-062/WO-718 D1: "Quitar" no longer removes anybody directly. It opens the `ConfirmDialog` — which names
 * the person and their role in this project — and the same request runs from the dialog's confirm button. A
 * failed removal stays inside the dialog, because the person is still a member.
 */
import { useId, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { PROJECT_ROLES, type OrganizationMember, type ProjectMemberDto, type ProjectRole } from '@prdm/contracts';
import { addProjectMember, removeProjectMember, updateProjectMemberRole } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { Button, ConfirmDialog, DataTable, NumberedCard, SelectField, SettingsHeader, type DataTableColumn } from '../components/index.js';
import { FormError } from '../components/FormError.js';
import { RoleCapabilities } from '../components/RoleCapabilities/RoleCapabilities.js';
import { roleCapabilitiesMessages } from '../components/RoleCapabilities/role-capabilities.messages.js';
import { projectRoleLabel } from '../lib/role-labels.js';
import { PersonCell } from './miembros/PersonCell.js';
import styles from './ProjectMembersSection.module.css';
import { memberMessages } from './members.messages.js';

const roleOptions = () => PROJECT_ROLES.map((role) => ({ value: role, label: projectRoleLabel(role) }));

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
  const addForm = useRef<HTMLFormElement>(null);
  const rolesTitleId = useId();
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
      onChanged();
    } catch (err) {
      setAddError(errorMessage(err));
    } finally {
      setAdding(false);
    }
  }

  const columns: readonly DataTableColumn<ProjectMemberDto>[] = [
    { key: 'person', header: t.person, render: (member) => <PersonCell plain name={member.name} email={member.email} you={member.userId === currentUserId} />, sortValue: (member) => member.name },
    {
      key: 'role',
      header: t.role,
      render: (member) =>
        canManage ? (
          <SelectField label={t.roleOf(member.email)} hideLabel value={member.role} options={roleOptions()} onChange={(value) => void handleRoleChange(member.userId, value as ProjectRole)} />
        ) : (
          <span className={styles.roleTag}>{projectRoleLabel(member.role)}</span>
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

  const canAdd = canManage && candidates.length > 0;
  const roles = roleCapabilitiesMessages();

  return (
    <div className={styles.screen}>
      <SettingsHeader
        group="project"
        title={t.projectTitle}
        subtitle={t.projectSubtitle}
        actions={
          canAdd ? (
            <Button type="button" variant="primary" onClick={() => addForm.current?.querySelector('select')?.focus()}>
              {t.addMember}
            </Button>
          ) : null
        }
      />
      <FormError message={rowError} />

      <NumberedCard number="01" title={t.peopleTitle} description={canManage ? t.peopleDescription : undefined}>
        <div className={styles.people}>
          <DataTable caption={t.peopleTitle} columns={columns} rows={members} getRowId={(member) => member.userId} />
        </div>
      </NumberedCard>

      {canManage ? (
        <NumberedCard number="02" title={t.addTitle} description={t.addDescription}>
          {canAdd ? (
            <form ref={addForm} className={styles.form} onSubmit={handleAdd} noValidate>
              <div className={styles.fields}>
                <SelectField
                  label={t.orgMember}
                  value={addUserId}
                  onChange={setAddUserId}
                  options={[{ value: '', label: t.chooseMember }, ...candidates.map((om) => ({ value: om.userId, label: om.email }))]}
                />
                <SelectField label={t.role} value={addRole} onChange={(value) => setAddRole(value as ProjectRole)} options={roleOptions()} hint={t.projectRoleHelp[addRole]} />
                <Button type="submit" className={styles.submit} disabled={adding || !addUserId}>
                  {t.add}
                </Button>
              </div>
              <FormError message={addError} />
            </form>
          ) : (
            <p className={styles.note}>{t.everyoneIn}</p>
          )}
        </NumberedCard>
      ) : null}

      <NumberedCard number={canManage ? '03' : '02'} title={roles.title} description={roles.hint} titleId={rolesTitleId}>
        <RoleCapabilities labelledBy={rolesTitleId} />
      </NumberedCard>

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
    </div>
  );
}
