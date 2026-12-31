/** «¿Por qué existe?»: what justifies it, its lineage, its feedback and the designs that implement it. */
import type { ReactElement } from 'react';
import { Link } from 'react-router';
import { FeatureState, KindTag } from '../FeatureTree/FeatureMarks.js';
import { MarkdownInline } from '../MarkdownInline.js';
import type { DocRef, WhyModel } from './detail-model.js';
import { FoldedList } from './FoldedList.js';
import type { DetailLinks } from './links.js';
import { arbolMessages } from '../../routes/arbol/arbol.messages.js';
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
        <FeatureState kind={doc.kind} status={doc.status} />
      </span>
    </div>
  );
}

function Feedback({ label, items, links }: { readonly label: string; readonly items: readonly DocRef[]; readonly links: DetailLinks }): ReactElement | null {
  if (items.length === 0) return null;
  return (
    <>
      <h4 className={styles.label}>{label}</h4>
      <FoldedList items={items} getKey={(item) => item.id} counted={arbolMessages().feedbackCount} className={styles.chips}>
        {(item) => (
          <span className={styles.chip}>
            <Link className="id" to={links.document(item.id)} title={item.title}>
              {item.id}
            </Link>
            <FeatureState kind={item.kind} status={item.status} />
          </span>
        )}
      </FoldedList>
    </>
  );
}

function Documents({ label, docs, counted, links }: { readonly label: string; readonly docs: readonly DocRef[]; readonly counted: (count: number) => string; readonly links: DetailLinks }): ReactElement | null {
  if (docs.length === 0) return null;
  return (
    <>
      <h4 className={styles.label}>{label}</h4>
      <FoldedList items={docs} getKey={(doc) => doc.id} counted={counted}>
        {(doc) => <DocRow doc={doc} links={links} />}
      </FoldedList>
    </>
  );
}

export function WhyBlock({ why, links }: { readonly why: WhyModel; readonly links: DetailLinks }): ReactElement {
  const t = arbolMessages();
  return (
    <>
      <Documents label={t.architects} docs={why.architects} counted={t.documentCount} links={links} />
      <Documents label={t.itsJustification} docs={why.chain} counted={t.documentCount} links={links} />
      {why.unjustified ? (
        <>
          <h4 className={styles.label}>{t.itsJustification}</h4>
          <p className={styles.muted}>{t.unjustified}</p>
        </>
      ) : null}
      <Documents label={t.childOf} docs={why.parents} counted={t.featureCount} links={links} />
      <Documents label={t.childFeatures} docs={why.children} counted={t.featureCount} links={links} />
      <Feedback label={t.relatedFeedback} items={why.relatedFeedback} links={links} />
      <Documents label={t.implementers} docs={why.implementers} counted={t.designCount} links={links} />
    </>
  );
}
