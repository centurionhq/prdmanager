/**
 * The cards that hand designs to whoever builds (SDD-168; canvas `Construir-Entrega*.dc.html`): nothing is
 * associated, published or approved until the person presses one.
 */
import { useId, type ReactElement } from 'react';
import type { ApproveDesignsCard, ConstruirCard, ConstruirCardAnswer, PublishDocumentCard } from '@prdm/contracts';
import { ActionCard } from '../../../components/ActionCard/ActionCard.js';
import styles from '../../../components/ActionCard/ActionCard.module.css';
import { Button } from '../../../components/Button/Button.js';
import { DesignPinList } from '../../../components/DesignPinList/DesignPinList.js';
import { formatShortDate } from '../../../lib/format-date.js';
import { sectionName } from '../../../lib/section-name.js';
import { deliveryMessages } from './delivery.messages.js';

type Card = Extract<ConstruirCard, { action: 'link_design' | 'unlink_design' | 'publish_document' | 'approve_designs' | 'approval_denied' }>;

const ACTIONS: ReadonlySet<string> = new Set(['link_design', 'unlink_design', 'publish_document', 'approve_designs', 'approval_denied']);
export const isDeliveryCard = (card: ConstruirCard): card is Card => card.kind === 'confirm' && ACTIONS.has(card.action);

export interface DeliveryCardProps {
  readonly card: Card;
  readonly onAnswer: (answer: ConstruirCardAnswer) => void;
  readonly disabled: boolean;
}

type Reply = (confirmed: boolean, extra?: { otherSection: true }) => void;

function PublishCard({ card, reply, disabled }: { readonly card: PublishDocumentCard; readonly reply: Reply; readonly disabled: boolean }): ReactElement {
  const generating = card.designs.filter((design) => design.generating);
  const [only] = generating;
  const one = generating.length === 1 && only ? only : null;
  const t = deliveryMessages();
  const accept = one ? t.publishWithVersion(one.revision) : generating.length > 0 ? t.publishFinished : t.publishAndPin;
  return (
    <ActionCard
      title={t.publishTitle(card.docId)}
      accept={accept}
      onAccept={() => reply(true)}
      disabled={disabled}
      {...(generating.length > 0
        ? {
            other: (
              <Button variant="secondary" disabled={disabled} onClick={() => reply(false)}>
                {one ? t.waitFor(one.revision + 1) : t.wait}
              </Button>
            ),
          }
        : { dismiss: t.notYet, onDismiss: () => reply(false) })}
    >
      <p>{t.buildersRead}</p>
      <DesignPinList designs={card.designs} />
      {card.skipped.map((title) => (
        <p key={title}>{t.noScreensYet(title)}</p>
      ))}
      {one ? <p>{t.ifYouWant(one.revision + 1)}</p> : null}
    </ActionCard>
  );
}

function whatChanges({ changes, replaces }: ApproveDesignsCard['designs'][number]): string {
  const t = deliveryMessages();
  const said = changes
    ? [changes.modified && t.modified(changes.modified), changes.added && t.added(changes.added, changes.modified > 0), changes.removed && t.removed(changes.removed)]
        .filter(Boolean)
        .join(', ')
    : '';
  return [said, t.replaces(replaces)].filter(Boolean).join(' · ');
}

function ApproveCard({ card, reply, disabled }: { readonly card: ApproveDesignsCard; readonly reply: Reply; readonly disabled: boolean }): ReactElement {
  const [first] = card.designs;
  const replacing = card.designs.length === 1 && first!.replaces !== undefined ? first! : null;
  const t = deliveryMessages();
  return (
    <ActionCard
      title={replacing ? t.approveVersionTitle(replacing.revision, card.docId) : t.approveAllTitle}
      accept={replacing ? t.approveThis : t.approveThese}
      onAccept={() => reply(true)}
      dismiss={replacing ? t.keepEditing : t.notNow}
      onDismiss={() => reply(false)}
      disabled={disabled}
    >
      {replacing ? (
        <>
          <p>
            <b>{t.pinned(replacing.revision)}</b>
          </p>
          <p>{whatChanges(replacing)}</p>
        </>
      ) : (
        <DesignPinList designs={card.designs} />
      )}
      <p>{t.yourApproval}</p>
    </ActionCard>
  );
}

function Denied({ approved }: { readonly approved: number | null }): ReactElement {
  const titleId = useId();
  const t = deliveryMessages();
  return (
    <section aria-labelledby={titleId} className={styles.card}>
      <strong id={titleId}>{t.cannotApprove}</strong>
      <p>{t.askAdmin(approved)}</p>
    </section>
  );
}

export function DeliveryCard({ card, onAnswer, disabled }: DeliveryCardProps): ReactElement {
  const reply: Reply = (confirmed, extra) => onAnswer({ cardId: card.id, kind: 'confirm', confirmed, ...extra });
  const t = deliveryMessages();
  if (card.action === 'publish_document') return <PublishCard card={card} reply={reply} disabled={disabled} />;
  if (card.action === 'approve_designs') return <ApproveCard card={card} reply={reply} disabled={disabled} />;
  if (card.action === 'approval_denied') return <Denied approved={card.approved} />;
  if (card.action === 'unlink_design') {
    return (
      <ActionCard title={t.unlinkTitle(card.title, card.docId)} accept={t.unlink} onAccept={() => reply(true)} dismiss={t.keep} onDismiss={() => reply(false)} disabled={disabled}>
        <p>{t.unlinkBody}</p>
        {card.approved ? <p>{t.recorded(card.approved.revision, formatShortDate(card.approved.approvedAt))}</p> : null}
      </ActionCard>
    );
  }
  return (
    <ActionCard
      title={t.linkTitle(card.title, card.docId)}
      accept={t.link}
      onAccept={() => reply(true)}
      disabled={disabled}
      other={
        <Button variant="secondary" disabled={disabled} onClick={() => reply(false, { otherSection: true })}>
          {t.otherSection}
        </Button>
      }
      dismiss={t.notNow}
      onDismiss={() => reply(false)}
    >
      <p>
        {card.sectionAnchor ? (
          <>
            {t.willIllustrate} <b>{sectionName(card.sectionAnchor)}</b>.{' '}
          </>
        ) : null}
        {t.pinnedOnPublish}
      </p>
    </ActionCard>
  );
}
