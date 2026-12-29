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
  const accept = one ? `Publicar con la versión ${one.revision}` : generating.length > 0 ? 'Publicar con las versiones terminadas' : 'Publicar y fijar';
  return (
    <ActionCard
      title={`¿Publico ${card.docId} con estos diseños?`}
      accept={accept}
      onAccept={() => reply(true)}
      disabled={disabled}
      {...(generating.length > 0
        ? {
            other: (
              <Button variant="secondary" disabled={disabled} onClick={() => reply(false)}>
                {one ? `Esperar a la ${one.revision + 1}` : 'Esperar'}
              </Button>
            ),
          }
        : { dismiss: 'Todavía no', onDismiss: () => reply(false) })}
    >
      <p>Quien construya va a leer estas versiones, aunque después sigas editando.</p>
      <DesignPinList designs={card.designs} />
      {card.skipped.map((title) => (
        <p key={title}>{`«${title}» todavía no tiene pantallas y no se fija.`}</p>
      ))}
      {one ? <p>{`Si querés que entre la ${one.revision + 1}, esperá a que termine.`}</p> : null}
    </ActionCard>
  );
}

const counted = (count: number, one: string, many: string): string | null => (count === 0 ? null : `${count} ${count === 1 ? one : many}`);

function whatChanges({ changes, replaces }: ApproveDesignsCard['designs'][number]): string {
  const said = changes
    ? [counted(changes.modified, 'pantalla modificada', 'pantallas modificadas'), counted(changes.added, changes.modified ? 'agregada' : 'pantalla agregada', 'agregadas'), counted(changes.removed, 'quitada', 'quitadas')]
        .filter(Boolean)
        .join(', ')
    : '';
  return [said, `reemplaza a la ${replaces}`].filter(Boolean).join(' · ');
}

function ApproveCard({ card, reply, disabled }: { readonly card: ApproveDesignsCard; readonly reply: Reply; readonly disabled: boolean }): ReactElement {
  const [first] = card.designs;
  const replacing = card.designs.length === 1 && first!.replaces !== undefined ? first! : null;
  return (
    <ActionCard
      title={replacing ? `¿Apruebo la versión ${replacing.revision} para ${card.docId}?` : '¿Apruebo las versiones actuales?'}
      accept={replacing ? 'Aprobar esta versión' : 'Aprobar estas versiones'}
      onAccept={() => reply(true)}
      dismiss={replacing ? 'Seguir editando' : 'Ahora no'}
      onDismiss={() => reply(false)}
      disabled={disabled}
    >
      {replacing ? (
        <>
          <p>
            <b>{`Queda fijada la versión ${replacing.revision}`}</b>
          </p>
          <p>{whatChanges(replacing)}</p>
        </>
      ) : (
        <DesignPinList designs={card.designs} />
      )}
      <p>La aprobación es tuya, el agente no aprueba. Queda en la auditoría.</p>
    </ActionCard>
  );
}

function Denied({ approved }: { readonly approved: number | null }): ReactElement {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className={styles.card}>
      <strong id={titleId}>No podés aprobar esta versión</strong>
      <p>
        {`Aprobar pide permiso de publicación. Pedíselo a un admin del proyecto.${approved === null ? '' : ` Quien construye sigue viendo la versión ${approved}.`}`}
      </p>
    </section>
  );
}

export function DeliveryCard({ card, onAnswer, disabled }: DeliveryCardProps): ReactElement {
  const reply: Reply = (confirmed, extra) => onAnswer({ cardId: card.id, kind: 'confirm', confirmed, ...extra });
  if (card.action === 'publish_document') return <PublishCard card={card} reply={reply} disabled={disabled} />;
  if (card.action === 'approve_designs') return <ApproveCard card={card} reply={reply} disabled={disabled} />;
  if (card.action === 'approval_denied') return <Denied approved={card.approved} />;
  if (card.action === 'unlink_design') {
    return (
      <ActionCard title={`¿Desasocio «${card.title}» de ${card.docId}?`} accept="Desasociar" onAccept={() => reply(true)} dismiss="Dejarlo" onDismiss={() => reply(false)} disabled={disabled}>
        <p>El diseño no se borra. Quien construya deja de verlo en sus órdenes.</p>
        {card.approved ? <p>{`La versión ${card.approved.revision}, aprobada el ${formatShortDate(card.approved.approvedAt)}, queda registrada.`}</p> : null}
      </ActionCard>
    );
  }
  return (
    <ActionCard
      title={`¿Asocio «${card.title}» a ${card.docId}?`}
      accept="Asociar"
      onAccept={() => reply(true)}
      disabled={disabled}
      other={
        <Button variant="secondary" disabled={disabled} onClick={() => reply(false, { otherSection: true })}>
          Elegir otra sección
        </Button>
      }
      dismiss="Ahora no"
      onDismiss={() => reply(false)}
    >
      <p>
        {card.sectionAnchor ? (
          <>
            Va a ilustrar la sección <b>{sectionName(card.sectionAnchor)}</b>.{' '}
          </>
        ) : null}
        Al publicar se fija la versión que tenga en ese momento.
      </p>
    </ActionCard>
  );
}
