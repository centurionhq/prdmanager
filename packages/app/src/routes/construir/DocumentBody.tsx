/**
 * The body of the living document, section by section (WO-914): each one can be explored on its own, where the
 * person reads it, rewrites it or takes it as the context of their next message.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { ConstruirDocumentEdit } from '@prdm/contracts';
import { MarkdownPreview } from '../../components/MarkdownPreview.js';
import { AgentChanges, AgentMark, Button, SectionExplorer } from '../../components/index.js';
import styles from './DocumentPane.module.css';
import { locateEdits } from './section-edits.js';
import { splitSections, type Section } from './sections.js';

/** The agent's changes in this document and how to undo one of them. */
export interface DocumentChanges {
  readonly edits: readonly ConstruirDocumentEdit[];
  readonly onUndo: (editId: string) => void;
  /** Why the last undo did not happen. */
  readonly error: string | null;
  readonly disabled: boolean;
}

export interface DocumentBodyProps {
  readonly changes: DocumentChanges;
  readonly markdown: string;
  readonly onUseAsContext: (sectionTitle: string) => void;
  /** Absent while the document cannot be edited from here. `false` when the section changed meanwhile. */
  readonly onWrite?: (opened: Section, content: string) => boolean;
}

const keyOf = (section: Section): string => `${section.heading}#${section.occurrence}`;

export function DocumentBody({ markdown, changes, onUseAsContext, onWrite }: DocumentBodyProps): ReactElement {
  const sections = splitSections(markdown);
  const { bySection, rest } = locateEdits(sections, changes.edits);
  const [clicked, setClicked] = useState<string | null>(null);
  const [exploring, setExploring] = useState<string | null>(null);
  const returnTo = useRef<string | null>(null);
  const buttons = useRef(new Map<string, HTMLDivElement>());
  const index = sections.findIndex((section) => keyOf(section) === exploring);
  const open = index < 0 ? null : sections[index]!;

  useEffect(() => {
    if (exploring !== null || returnTo.current === null) return;
    buttons.current.get(returnTo.current)?.querySelector('button')?.focus();
    returnTo.current = null;
  }, [exploring]);

  if (open) {
    return (
      <SectionExplorer
        key={keyOf(open)}
        section={open}
        position={index + 1}
        total={sections.length}
        editable={onWrite !== undefined}
        onClose={() => {
          returnTo.current = keyOf(open);
          setExploring(null);
        }}
        onUseAsContext={() => onUseAsContext(open.title)}
        onSave={(content, opened) => onWrite?.({ ...open, content: opened }, content) ?? false}
      />
    );
  }

  const undo = (editId: string): void => {
    setClicked(editId);
    changes.onUndo(editId);
  };
  const others = <AgentChanges title="Otros cambios del agente" edits={rest} onUndo={changes.onUndo} disabled={changes.disabled} error={null} />;

  if (sections.length === 0) {
    return (
      <>
        {others}
        {markdown.trim() === '' ? <p className={styles.muted}>Todavía no tiene contenido.</p> : <MarkdownPreview body={markdown} />}
      </>
    );
  }
  const preamble = markdown.slice(0, sections[0]!.start);

  return (
    <>
      {others}
      {preamble.trim() === '' ? null : <MarkdownPreview body={preamble} />}
      {sections.map((section, position) => (
        <div
          key={keyOf(section)}
          className={styles.section}
          ref={(node) => {
            if (node) buttons.current.set(keyOf(section), node);
          }}
        >
          <MarkdownPreview body={markdown.slice(section.start, sections[position + 1]?.start)} />
          {bySection.get(section)?.map((edit) => (
            <AgentMark
              key={edit.id}
              place={section.title}
              elsewhere={[...bySection.values()].filter((found) => found.includes(edit)).length > 1}
              summary={edit.summary}
              disabled={changes.disabled}
              error={clicked === edit.id ? changes.error : null}
              onUndo={() => undo(edit.id)}
            />
          ))}
          <Button variant="ghost" size="sm" className={styles.explore} aria-label={`Explorar la sección ${section.title}`} onClick={() => setExploring(keyOf(section))}>
            Explorar
          </Button>
        </div>
      ))}
    </>
  );
}
