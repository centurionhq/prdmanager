/** «¿Por qué existe?»: what justifies it, its lineage, its feedback and the designs that implement it. */
import type { ReactElement } from 'react';
import { Link } from 'react-router';
import { FeatureState, KindTag } from '../FeatureTree/FeatureMarks.js';
import { MarkdownInline } from '../MarkdownInline.js';
import type { DocRef, WhyModel } from './detail-model.js';
import { FoldedList } from './FoldedList.js';
import type { DetailLinks } from './links.js';
import styles from './FeatureDetail.module.css';

function DocRow({ doc, links }: { readonly doc: DocRef; readonly links: DetailLinks }): ReactElement {
  return (
    <div className={styles.docRow}>
      <KindTag kind={doc.kind} />
      <Link className={styles.docTitle} to={links.document(doc.id)}>
        <MarkdownInline text={doc.title} />
      </Link>
      <span className={styles.docFoot}>
        <span className="id">{doc.id}</span>
        <FeatureState status={doc.status} />
      </span>
    </div>
  );
}

const FEEDBACK_STATES: Readonly<Record<string, string>> = { new: 'Abierto', triaged: 'Triado', closed: 'Cerrado', dismissed: 'Descartado' };

function Feedback({ label, items, links }: { readonly label: string; readonly items: readonly DocRef[]; readonly links: DetailLinks }): ReactElement | null {
  if (items.length === 0) return null;
  return (
    <>
      <h4 className={styles.label}>{label}</h4>
      <FoldedList items={items} getKey={(item) => item.id} noun={['feedback', 'feedbacks']} className={styles.chips}>
        {(item) => (
          <span className={styles.chip}>
            <Link className="id" to={links.document(item.id)} title={item.title}>
              {item.id}
            </Link>
            {item.status ? <span className={styles.muted}>{FEEDBACK_STATES[item.status] ?? item.status}</span> : null}
          </span>
        )}
      </FoldedList>
    </>
  );
}

function Documents({ label, docs, noun, links }: { readonly label: string; readonly docs: readonly DocRef[]; readonly noun: readonly [string, string]; readonly links: DetailLinks }): ReactElement | null {
  if (docs.length === 0) return null;
  return (
    <>
      <h4 className={styles.label}>{label}</h4>
      <FoldedList items={docs} getKey={(doc) => doc.id} noun={noun}>
        {(doc) => <DocRow doc={doc} links={links} />}
      </FoldedList>
    </>
  );
}

export function WhyBlock({ why, links }: { readonly why: WhyModel; readonly links: DetailLinks }): ReactElement {
  return (
    <>
      <Documents label="Arquitecta a" docs={why.architects} noun={['documento', 'documentos']} links={links} />
      <Documents label="Lo justifica" docs={why.chain} noun={['documento', 'documentos']} links={links} />
      {why.unjustified ? (
        <>
          <h4 className={styles.label}>Lo justifica</h4>
          <p className={styles.muted}>No hay un documento registrado que la justifique.</p>
        </>
      ) : null}
      <Documents label="Hija de" docs={why.parents} noun={['feature', 'features']} links={links} />
      <Documents label="Features hijas" docs={why.children} noun={['feature', 'features']} links={links} />
      <Feedback label="Feedback relacionado" items={why.relatedFeedback} links={links} />
      <Documents label="Lo implementan" docs={why.implementers} noun={['diseño', 'diseños']} links={links} />
    </>
  );
}
