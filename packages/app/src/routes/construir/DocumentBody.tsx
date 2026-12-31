/**
 * The body of the living document, section by section (WO-914): each one can be explored on its own, where the
 * person reads it, rewrites it or takes it as the context of their next message.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { ConstruirDocumentEdit } from '@prdm/contracts';
import { MarkdownPreview } from '../../components/MarkdownPreview.js';
import { AgentChanges, AgentMark, AgentTrace, Button, SectionExplorer } from '../../components/index.js';
import styles from './DocumentPane.module.css';
import { locateEdits } from './section-edits.js';
import { splitSections, type Section } from './sections.js';
import { documentMessages } from './document.messages.js';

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
  /** Absent where there is no conversation to take a section to. */
  readonly onUseAsContext?: (sectionTitle: string) => void;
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
  // Kept as last seen if its heading goes away meanwhile, so what is being written is not lost with it.
  const lastSeen = useRef<{ section: Section; position: number } | null>(null);
  if (index >= 0) lastSeen.current = { section: sections[index]!, position: index + 1 };
  const open = exploring === null ? null : lastSeen.current?.section;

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
        position={lastSeen.current!.position}
        total={Math.max(sections.length, lastSeen.current!.position)}
        editable={onWrite !== undefined}
        onClose={() => {
          returnTo.current = keyOf(open);
          setExploring(null);
        }}
        onUseAsContext={onUseAsContext && (() => onUseAsContext(open.title))}
        onSave={(content, opened) => onWrite?.({ ...open, content: opened }, content) ?? false}
      />
    );
  }

  const undo = (editId: string): void => {
    setClicked(editId);
    changes.onUndo(editId);
  };
  // Only what was asked from here is said here: the conversation reports its own.
  const restError = rest.some((edit) => edit.id === clicked) ? changes.error : null;
  const others = <AgentChanges title={documentMessages().otherChanges} edits={rest} onUndo={undo} disabled={changes.disabled} error={restError} />;

  if (sections.length === 0) {
    return (
      <>
        {others}
        {markdown.trim() === '' ? <p className={styles.muted}>{documentMessages().noContent}</p> : <MarkdownPreview body={markdown} />}
      </>
    );
  }
  const preamble = markdown.slice(0, sections[0]!.start);
  // Where each change is told: the first section it wrote.
  const told = new Map<string, { readonly from: Section; elsewhere: boolean }>();
  for (const section of sections) {
    for (const { id } of bySection.get(section) ?? []) {
      const seen = told.get(id);
      if (seen) seen.elsewhere = true;
      else told.set(id, { from: section, elsewhere: false });
    }
  }

  return (
    <>
      {others}
      {preamble.trim() === '' ? null : <MarkdownPreview body={preamble} />}
      {sections.map((section, position) => {
        const wrote = bySection.get(section) ?? [];
        const here = wrote.filter((edit) => told.get(edit.id)!.from === section);
        return (
          <div
            key={keyOf(section)}
            className={styles.section}
            ref={(node) => {
              if (node) buttons.current.set(keyOf(section), node);
            }}
          >
            <MarkdownPreview body={markdown.slice(section.start, sections[position + 1]?.start)} />
            {here.map((edit) => (
              <AgentMark
                key={edit.id}
                place={section.title}
                elsewhere={told.get(edit.id)!.elsewhere}
                summary={edit.summary}
                disabled={changes.disabled}
                error={clicked === edit.id ? changes.error : null}
                onUndo={() => undo(edit.id)}
              />
            ))}
            {here.length === 0 && wrote.length > 0 ? (
              <AgentTrace place={section.title} changes={wrote.map(({ id, summary }) => ({ id, summary, from: told.get(id)!.from.title }))} />
            ) : null}
            <Button variant="ghost" size="sm" className={styles.explore} aria-label={documentMessages().exploreSection(section.title)} onClick={() => setExploring(keyOf(section))}>
              {documentMessages().explore}
            </Button>
          </div>
        );
      })}
    </>
  );
}
