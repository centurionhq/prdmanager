/**
 * The "Agente / Comentarios / Versiones / Validación" side panel (SDD-013 §"Documentos", WO-359,
 * `Documento.dc.html`): one bordered card with real tabs (WO-348's `Tabs`) around the four existing,
 * already-tested panels — never touches their own business logic, only where they're mounted.
 */
import { useState, type ReactElement } from 'react';
import type { PermissionSubject, ValidationIssueSummary } from '@prdm/contracts';
import { Tabs } from '../components/index.js';
import { AgentPanel } from '../components/AgentPanel.js';
import { CommentsPanel } from '../components/CommentsPanel.js';
import { VersionsPanel } from '../components/VersionsPanel.js';
import { ValidationPanel } from '../components/ValidationPanel.js';
import { documentoMessages } from './documento/documento.messages.js';
import styles from './DocumentPanelTabs.module.css';

const TAB_IDS: readonly string[] = ['agente', 'comentarios', 'versiones', 'validacion'];

export interface DocumentPanelTabsProps {
  readonly subject: PermissionSubject;
  /** The tab to open on; "Agente" when absent or unknown. */
  readonly initialTab?: string | null;
  readonly lastValidation: ValidationIssueSummary[] | null;
  readonly canRequestReview: boolean;
  readonly canPublish: boolean;
  readonly canArchive: boolean;
  readonly busy: boolean;
  readonly onRequestReview: () => void;
  readonly onPublish: () => void;
  readonly onArchive: () => void;
}

export function DocumentPanelTabs({
  subject,
  initialTab,
  lastValidation,
  canRequestReview,
  canPublish,
  canArchive,
  busy,
  onRequestReview,
  onPublish,
  onArchive,
}: DocumentPanelTabsProps): ReactElement {
  const [activeId, setActiveId] = useState(TAB_IDS.find((tab) => tab === initialTab) ?? 'agente');

  const t = documentoMessages();

  return (
    <div className={styles.card}>
      <Tabs
        ariaLabel={t.panelLabel}
        idPrefix="document-panel"
        activeId={activeId}
        onChange={setActiveId}
        tabs={[
          // WO-501: kept mounted so switching tabs mid-turn no longer aborts the agent's answer.
          { id: 'agente', label: t.tabAgent, panel: <AgentPanel subject={subject} />, keepMounted: true },
          { id: 'comentarios', label: t.tabComments, panel: <CommentsPanel subject={subject} /> },
          { id: 'versiones', label: t.tabVersions, panel: <VersionsPanel subject={subject} /> },
          {
            id: 'validacion',
            label: t.tabValidation,
            panel: (
              <ValidationPanel
                subject={subject}
                initialIssues={lastValidation}
                canRequestReview={canRequestReview}
                canPublish={canPublish}
                canArchive={canArchive}
                busy={busy}
                onRequestReview={onRequestReview}
                onPublish={onPublish}
                onArchive={onArchive}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
