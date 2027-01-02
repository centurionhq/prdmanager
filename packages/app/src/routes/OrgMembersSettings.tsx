/**
 * `/o/:orgSlug/ajustes/miembros` (SDD-006 §Permisos "Miembros, roles ... auditados", WO-118): member
 * list with role changes/removal, invite-by-email (`InviteMemberForm`) and pending-invitation
 * list/revoke. Mutating controls are gated to org owners/admins client-side (`isOrgAdmin`) purely for UX
 * — every mutation still goes through the real `/api/app/organizations/:orgSlug/*` routes, which enforce
 * it again server-side and reject (surfaced here as a normal form error) a rule this screen doesn't even
 * try to pre-empt, like removing the organization's last owner.
 *
 * WO-363 additions: a "Proyectos" column (how many of the org's own projects each member actually has a
 * `project_members` row in — there's no batch endpoint for this yet, so it's `listProjectMembers` once
 * per project and counted client-side, fine at this screen's scale), blocking self-removal the same way
 * `ProjectMembersSection` does, and a "Reenviar" action on pending invitations (`resendInvitation`,
 * WO-343) with its own short-lived confirmation banner.
 *
 * SDD-056/PRD-036: rebuilt on the design-system pieces (`PageHeader`, `DataTable`, `Modal`, `SelectField`,
 * `Button`). It lives in `OrgShell`, not under the project's Ajustes layout, so it keeps its own `h1`. Same
 * requests, same rules; the invite form opens from the primary action instead of sitting under the tables.
 *
 * SDD-062/WO-718: removing a member and revoking an invitation are the same destructive gesture on two
 * different resources, so one discriminated state (`{ kind, id, email, … } | null`) drives a single
 * `ConfirmDialog`. The rows only open it; the mutation runs from its confirm button, and a failure stays in
 * the dialog (the member/invitation is still there) instead of the row banner.
 */
import { useEffect, useState, type ReactElement } from 'react';
import { ORG_ROLES, type AccessRequest, type InvitationSummary, type OrganizationMember, type OrgRole, type ProjectSummary } from '@prdm/contracts';
import {
  approveAccessRequest,
  getSession,
  listAccessRequests,
  listOrganizationInvitations,
  listOrganizationMembers,
  listProjectMembers,
  listProjects,
  rejectAccessRequest,
  removeOrganizationMember,
  resendInvitation,
  revokeOrganizationInvitation,
  updateOrganizationMemberRole,
} from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { isOrgAdmin } from '../auth/org-role.js';
import { orgRoleLabel } from '../lib/role-labels.js';
import { Button, ConfirmDialog, DataTable, Modal, Notice, PageHeader, SelectField, Skeleton, type DataTableColumn } from '../components/index.js';
import { FormError } from '../components/FormError.js';
import { formatDate, formatDateTime } from '../lib/format-date.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { InviteMemberForm } from './InviteMemberForm.js';
import { useOrgShellContext } from './OrgShell.js';
import { PersonCell } from './miembros/PersonCell.js';
import styles from './OrgMembersSettings.module.css';
import { memberMessages } from './members.messages.js';

/** D3 (WO-718): one dialog, so one state. `role` is the plate's second line for a member; an invitation's is
 * fixed ("Invitación pendiente"), which is what it is. */
type ConfirmTarget =
  | { readonly kind: 'member'; readonly id: string; readonly email: string; readonly role: OrgRole }
  | { readonly kind: 'invite'; readonly id: string; readonly email: string };

/** Copy of the two destructive gestures this screen confirms (WO-718): short title, the consequence as the
 * description, and the resource named by the dialog's own plate. Never a consequence the product does not have. */
function removeMemberCopy() {
  const t = memberMessages();
  return { title: t.removeFromOrg, description: t.removeFromOrgDescription, confirmLabel: t.remove, busyLabel: t.removing };
}

function revokeInviteCopy() {
  const t = memberMessages();
  return { title: t.revokeInvite, description: t.revokeInviteDescription, confirmLabel: t.revokeInvite, busyLabel: t.revoking };
}

function invitationStatusLabel(status: string): string {
  return (memberMessages().invitationStatus as Readonly<Record<string, string>>)[status] ?? status;
}

interface Loaded {
  members: OrganizationMember[];
  invitations: InvitationSummary[];
  accessRequests: AccessRequest[];
  projects: ProjectSummary[];
  projectCountByUserId: Map<string, number>;
  currentUserId: string | null;
}

async function countProjectsByMember(orgSlug: string, projects: ProjectSummary[]): Promise<Map<string, number>> {
  const memberLists = await Promise.all(projects.map((project) => listProjectMembers(orgSlug, project.slug)));
  const counts = new Map<string, number>();
  for (const members of memberLists) {
    for (const member of members) {
      counts.set(member.userId, (counts.get(member.userId) ?? 0) + 1);
    }
  }
  return counts;
}

export function OrgMembersSettings(): ReactElement {
  const t = memberMessages();
  const { orgSlug, currentOrg } = useOrgShellContext();
  const canManage = isOrgAdmin(currentOrg.role);
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<AccessRequest | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  useDocumentTitle(t.orgTitle(currentOrg.name));

  async function reload(): Promise<void> {
    try {
      const [members, invitations, accessRequests, projects, session] = await Promise.all([
        listOrganizationMembers(orgSlug),
        canManage ? listOrganizationInvitations(orgSlug) : Promise.resolve([]),
        canManage ? listAccessRequests(orgSlug) : Promise.resolve([]),
        listProjects(orgSlug),
        getSession(),
      ]);
      const projectCountByUserId = await countProjectsByMember(orgSlug, projects);
      setData({ members, invitations, accessRequests, projects, projectCountByUserId, currentUserId: session?.user.id ?? null });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function showToast(message: string): void {
    setToast(message);
    setTimeout(() => setToast(null), 4000);
  }

  useEffect(() => {
    setData(null);
    setError(null);
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgSlug]);

  async function handleRoleChange(userId: string, role: OrgRole): Promise<void> {
    setRowError(null);
    try {
      await updateOrganizationMemberRole(orgSlug, userId, role);
      await reload();
    } catch (err) {
      setRowError(errorMessage(err));
    }
  }

  /** Same request, same reload; it now runs from the dialog's confirm button only, and its error stays in the
   * dialog because the member is still there. */
  async function handleRemove(userId: string): Promise<void> {
    setRowError(null);
    setConfirmError(null);
    setConfirming(true);
    try {
      await removeOrganizationMember(orgSlug, userId);
      setConfirmTarget(null);
      await reload();
    } catch (err) {
      setConfirmError(errorMessage(err));
    } finally {
      setConfirming(false);
    }
  }

  /** Same as `handleRemove`, for the pending invitation the dialog is naming. */
  async function handleRevoke(invitationId: string): Promise<void> {
    setRowError(null);
    setConfirmError(null);
    setConfirming(true);
    try {
      await revokeOrganizationInvitation(orgSlug, invitationId);
      setConfirmTarget(null);
      await reload();
    } catch (err) {
      setConfirmError(errorMessage(err));
    } finally {
      setConfirming(false);
    }
  }

  function askConfirmation(target: ConfirmTarget): void {
    setConfirmError(null);
    setConfirmTarget(target);
  }

  function cancelConfirmation(): void {
    setConfirmTarget(null);
    setConfirmError(null);
  }

  async function handleResend(invitationId: string): Promise<void> {
    setRowError(null);
    try {
      await resendInvitation(orgSlug, invitationId);
      showToast(t.resent);
    } catch (err) {
      setRowError(errorMessage(err));
    }
  }

  async function handleApprove(request: AccessRequest): Promise<void> {
    setRowError(null);
    try {
      const result = await approveAccessRequest(orgSlug, request.id);
      showToast(result?.alreadyMember === true ? t.alreadyMember(request.email) : t.sentTo(request.email));
      await reload();
    } catch (err) {
      setRowError(errorMessage(err));
    }
  }

  function closeRejectDialog(): void {
    setRejectTarget(null);
    setRejectReason('');
  }

  async function handleReject(): Promise<void> {
    if (!rejectTarget) return;
    setRowError(null);
    try {
      await rejectAccessRequest(orgSlug, rejectTarget.id, rejectReason.trim() || undefined);
      closeRejectDialog();
      await reload();
    } catch (err) {
      closeRejectDialog();
      setRowError(errorMessage(err));
    }
  }

  if (error) return <FormError message={error} />;
  if (!data) return <Skeleton rows={4} />;

  const ROLE_OPTIONS = ORG_ROLES.map((r) => ({ value: r, label: orgRoleLabel(r) }));

  const memberColumns: readonly DataTableColumn<OrganizationMember>[] = [
    { key: 'person', header: t.person, render: (member) => <PersonCell name={member.name} email={member.email} you={member.userId === data.currentUserId} />, sortValue: (member) => member.name },
    {
      key: 'role',
      header: t.role,
      render: (member) =>
        canManage ? (
          <SelectField label={t.roleOf(member.email)} hideLabel value={member.role} options={ROLE_OPTIONS} onChange={(value) => void handleRoleChange(member.userId, value as OrgRole)} />
        ) : (
          orgRoleLabel(member.role)
        ),
    },
    { key: 'projects', header: t.projects, align: 'end', render: (member) => data.projectCountByUserId.get(member.userId) ?? 0 },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: t.actionsColumn,
            align: 'end' as const,
            render: (member: OrganizationMember) =>
              member.userId === data.currentUserId ? (
                <span className={styles.cannotRemove}>{t.cannotRemoveSelf}</span>
              ) : (
                <Button type="button" variant="destructive" size="sm" aria-label={t.removeNamed(member.email)} onClick={() => askConfirmation({ kind: 'member', id: member.userId, email: member.email, role: member.role })}>
                  {t.remove}
                </Button>
              ),
          },
        ]
      : []),
  ];

  const invitationColumns: readonly DataTableColumn<InvitationSummary>[] = [
    { key: 'email', header: t.email, render: (invitation) => invitation.email },
    { key: 'role', header: t.role, render: (invitation) => orgRoleLabel(invitation.role) },
    { key: 'status', header: t.status, render: (invitation) => invitationStatusLabel(invitation.status) },
    { key: 'expires', header: t.expires, render: (invitation) => formatDate(invitation.expiresAt) },
    {
      key: 'actions',
      header: t.actionsColumn,
      align: 'end',
      render: (invitation) => (
        <span className={styles.rowActions}>
          {invitation.status === 'pending' ? (
            <Button type="button" variant="ghost" size="sm" aria-label={t.resendTo(invitation.email)} onClick={() => void handleResend(invitation.id)}>
              {t.resend}
            </Button>
          ) : null}
          <Button type="button" variant="destructive" size="sm" aria-label={t.revokeInviteOf(invitation.email)} onClick={() => askConfirmation({ kind: 'invite', id: invitation.id, email: invitation.email })}>
            {t.revoke}
          </Button>
        </span>
      ),
    },
  ];

  const accessRequestColumns: readonly DataTableColumn<AccessRequest>[] = [
    { key: 'person', header: t.person, render: (r) => (r.name ? `${r.name} · ${r.email}` : r.email), sortValue: (r) => r.email },
    { key: 'message', header: t.message, render: (r) => r.message ?? t.noMessage },
    { key: 'createdAt', header: t.when, render: (r) => formatDateTime(r.createdAt) },
    {
      key: 'actions',
      header: t.actionsColumn,
      align: 'end',
      render: (r) => (
        <span className={styles.rowActions}>
          <Button type="button" variant="primary" size="sm" aria-label={t.approveNamed(r.email)} onClick={() => void handleApprove(r)}>
            {t.approve}
          </Button>
          <Button type="button" variant="destructive" size="sm" aria-label={t.rejectNamed(r.email)} onClick={() => setRejectTarget(r)}>
            {t.reject}
          </Button>
        </span>
      ),
    },
  ];

  // One dialog, two resources: the invite wording never claims irreversibility, because a person can always be
  // invited again (P5). The member copy is the default so the always-mounted dialog has real copy when closed.
  const confirmCopy = confirmTarget?.kind === 'invite' ? revokeInviteCopy() : removeMemberCopy();

  return (
    <div className={styles.screen}>
      <PageHeader
        title={t.orgTitle(currentOrg.name)}
        subtitle={t.orgSubtitle}
        actions={
          canManage ? (
            <Button type="button" variant="primary" onClick={() => setInviting(true)}>
              {t.invitePerson}
            </Button>
          ) : undefined
        }
      />
      <FormError message={rowError} />
      {canManage ? (
        <div className={styles.roles}>
          <p>{t.orgRolesNote}</p>
          <dl>
            {ORG_ROLES.map((role) => (
              <div key={role}>
                <dt>{orgRoleLabel(role)}</dt>
                <dd>{t.orgRoleHelp[role]}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
      <DataTable caption={t.orgMembersCaption} columns={memberColumns} rows={data.members} getRowId={(member) => member.userId} />

      {canManage ? (
        <>
          <section className={styles.invitations} aria-labelledby="org-invitations-title">
            <h2 id="org-invitations-title" className={styles.sectionTitle}>
              {t.pendingInvitations}
            </h2>
            {data.invitations.length === 0 ? (
              <p className={styles.empty}>{t.noInvitations}</p>
            ) : (
              <DataTable caption={t.pendingInvitations} columns={invitationColumns} rows={data.invitations} getRowId={(invitation) => invitation.id} />
            )}
          </section>

          <section className={styles.accessRequests} aria-labelledby="org-access-requests-title">
            <h2 id="org-access-requests-title" className={styles.sectionTitle}>
              {t.accessRequests}
            </h2>
            {data.accessRequests.length === 0 ? (
              <p className={styles.empty}>{t.noAccessRequests}</p>
            ) : (
              <DataTable caption={t.accessRequests} columns={accessRequestColumns} rows={data.accessRequests} getRowId={(r) => r.id} />
            )}
          </section>

          <Modal
            open={rejectTarget !== null}
            title={t.rejectTitle}
            description={rejectTarget ? t.rejectDescription(rejectTarget.email) : undefined}
            onClose={closeRejectDialog}
            footer={
              <>
                <Button type="button" variant="secondary" onClick={closeRejectDialog}>
                  {t.cancel}
                </Button>
                <Button type="button" variant="destructive" onClick={() => void handleReject()}>
                  {t.reject}
                </Button>
              </>
            }
          >
            <div className={styles.field}>
              <label htmlFor="reject-reason">{t.reason}</label>
              <textarea id="reject-reason" className={styles.textarea} maxLength={500} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
            </div>
          </Modal>

          <Modal open={inviting} title={t.inviteMember} description={t.inviteDescription} onClose={() => setInviting(false)}>
            <InviteMemberForm
              orgSlug={orgSlug}
              projects={data.projects}
              canInviteOwner={currentOrg.role === 'owner'}
              onInvited={() => {
                setInviting(false);
                void reload();
              }}
              onCancel={() => setInviting(false)}
            />
          </Modal>

          <ConfirmDialog
            open={confirmTarget !== null}
            title={confirmCopy.title}
            description={confirmCopy.description}
            resource={confirmTarget ? { name: confirmTarget.email, meta: confirmTarget.kind === 'member' ? orgRoleLabel(confirmTarget.role) : t.pendingInvitation } : undefined}
            confirmLabel={confirmCopy.confirmLabel}
            busyLabel={confirmCopy.busyLabel}
            error={confirmError}
            pending={confirming}
            onConfirm={() => {
              if (!confirmTarget) return;
              if (confirmTarget.kind === 'member') void handleRemove(confirmTarget.id);
              else void handleRevoke(confirmTarget.id);
            }}
            onCancel={cancelConfirmation}
          />
        </>
      ) : null}

      {toast ? (
        <div role="status">
          <Notice>{toast}</Notice>
        </div>
      ) : null}
    </div>
  );
}
