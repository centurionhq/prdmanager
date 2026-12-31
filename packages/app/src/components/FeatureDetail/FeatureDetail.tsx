/**
 * The right-hand side of the Árbol (SDD-187): a header and the three questions, in that order. It reads the
 * node, its branch without the governed code and then the code refs of the branch's blueprints. Remount it
 * (`key`) to show another document.
 */
import { useMemo, useState, type ReactElement } from 'react';
import { Link } from 'react-router';
import type { NodeDetail, Subgraph } from '@prdm/core';
import type { CodeRefDto, DriftIssueDto } from '@prdm/contracts';
import { getFeatureBranch, getNode, listCodeRefs } from '../../api/client.js';
import { errorMessage } from '../../api/error-message.js';
import { useApiQuery, type ApiQueryState } from '../../api/use-api-query.js';
import { Button } from '../Button/Button.js';
import { ErrorState } from '../ErrorState/ErrorState.js';
import { CodeMark, codePresence, DriftMark, FeatureState, KindTag } from '../FeatureTree/FeatureMarks.js';
import { MarkdownInline } from '../MarkdownInline.js';
import { Absence, Block, Loading } from './Block.js';
import { ClosureModal } from './ClosureModal.js';
import { buildWhere, buildWhy, buildWork, type WorkModel } from './detail-model.js';
import { detailLinks } from './links.js';
import { WhereBlock } from './WhereBlock.js';
import { WhyBlock } from './WhyBlock.js';
import { WorkBlock } from './WorkBlock.js';
import styles from './FeatureDetail.module.css';

export interface FeatureDetailProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly featureId: string;
  /** A project maps to one repository; `owner/repo` when the project knows it. */
  readonly githubRepository: string | null;
  readonly driftRefs: ReadonlySet<string>;
  /** `null` while the drift report is not there: the paths are listed without a verdict. */
  readonly driftIssues: readonly DriftIssueDto[] | null;
  readonly orphanRefs: ReadonlySet<string> | null;
  readonly canClose: boolean;
  readonly canForceClose: boolean;
  /** This screen with another id open. */
  readonly treeHref: (id: string) => string;
  readonly onClosed?: () => void;
}

export function FeatureDetail({ orgSlug, projectSlug, featureId, githubRepository, driftRefs, driftIssues, orphanRefs, canClose, canForceClose, treeHref, onClosed }: FeatureDetailProps): ReactElement {
  const [closureOpen, setClosureOpen] = useState(false);
  const scope = `${orgSlug}:${projectSlug}:${featureId}`;
  const node = useApiQuery<NodeDetail>(`node:${scope}`, () => getNode(orgSlug, projectSlug, featureId), [scope]);
  const branch = useApiQuery<Subgraph>(`branch:${scope}`, () => getFeatureBranch(orgSlug, projectSlug, featureId, 'orders'), [scope]);
  const why = useMemo(() => (branch.data ? buildWhy(branch.data, featureId) : null), [branch.data, featureId]);
  const work = useMemo(() => (branch.data ? buildWork(branch.data) : null), [branch.data]);
  const blueprintIds = why?.blueprints.map((doc) => doc.id);
  const blueprintKey = blueprintIds?.join();
  const codeRefs = useApiQuery<readonly CodeRefDto[] | null>(
    blueprintKey === undefined ? 'code-refs:none' : `code-refs:${orgSlug}:${projectSlug}:${blueprintKey}`,
    () => (blueprintIds ? listCodeRefs(orgSlug, projectSlug, blueprintIds) : Promise.resolve(null)),
    [orgSlug, projectSlug, blueprintKey],
  );
  const links = detailLinks(orgSlug, projectSlug, treeHref);
  const view = node.data?.node;
  const isFeature = view?.label === 'Feature';
  // Work orders and feedback may come without a `kind`.
  const kind = view ? view.kind || view.id.split('-')[0]! : '';

  return (
    <article className={styles.detail} aria-label={`Detalle de ${featureId}`}>
      {node.status === 'error' ? <ErrorState title={`No pudimos cargar ${featureId}`} body={errorMessage(node.error)} onRetry={node.retry} /> : null}
      {node.status === 'cargando' ? (
        <div className={styles.head}>
          <Loading text={`Cargando ${featureId}…`} rows={2} />
        </div>
      ) : null}
      {view ? (
        <header className={styles.head}>
          <div className={styles.headMarks}>
            <KindTag kind={kind} />
            <span className="id">{view.id}</span>
            <FeatureState kind={kind} status={view.status} />
            {isFeature ? <CodeMark hasCode={codePresence(view.id, view.kind, orphanRefs)} /> : null}
            {driftRefs.has(view.id) ? <DriftMark /> : null}
          </div>
          <h2 className={styles.title}>
            <MarkdownInline text={view.title} />
          </h2>
          {why && why.justifiedBy.length > 0 ? (
            <p className={styles.muted}>
              La justifica{' '}
              {why.justifiedBy.map((doc, index) => (
                <span key={doc.id}>
                  {index > 0 ? ', ' : ''}
                  <Link className="id" to={links.tree(doc.id)}>
                    {doc.id}
                  </Link>
                </span>
              ))}
              .
            </p>
          ) : null}
          {canClose && isFeature && view.status !== 'closed' ? (
            <Button variant="secondary" className={styles.close} onClick={() => setClosureOpen(true)}>
              Cerrar feature
            </Button>
          ) : null}
        </header>
      ) : null}

      <Block step="01" title="¿Por qué existe?">
        <FromBranch branch={branch} loading={`Cargando lo que justifica a ${featureId}…`} failed={<Absence title="La cadena que la justifica llega con las órdenes." />}>
          {why ? <WhyBlock why={why} links={links} /> : null}
        </FromBranch>
      </Block>
      <Block step="02" title="¿Qué se hizo?">
        <FromBranch
          branch={branch}
          loading={`Cargando las órdenes de ${featureId}…`}
          failed={<ErrorState title={`No se pudieron leer las órdenes de ${featureId}`} body="Sin esa lectura no hay desenlace ni órdenes por resultado. Reintentá para volver a pedirlas." onRetry={branch.retry} />}
        >
          {work ? <WorkBlock featureId={featureId} work={work} links={links} repository={githubRepository} /> : null}
        </FromBranch>
      </Block>
      <Block step="03" title="¿Dónde vive?">
        <FromBranch branch={branch} loading={`Cargando las rutas de ${featureId}…`} failed={<Absence title={`Las rutas de ${featureId} llegan con las órdenes.`} />}>
          {work ? <Where featureId={featureId} codeRefs={codeRefs} work={work} driftIssues={driftIssues} repository={githubRepository} /> : null}
        </FromBranch>
      </Block>

      {view && isFeature ? (
        <ClosureModal
          open={closureOpen}
          orgSlug={orgSlug}
          projectSlug={projectSlug}
          featureId={featureId}
          featureTitle={view.title}
          canForceClose={canForceClose}
          onClose={() => setClosureOpen(false)}
          onClosed={() => {
            setClosureOpen(false);
            node.retry();
            onClosed?.();
          }}
        />
      ) : null}
    </article>
  );
}

/** What the three blocks show while the branch is not there. */
function FromBranch({ branch, loading, failed, children }: { readonly branch: ApiQueryState<Subgraph>; readonly loading: string; readonly failed: ReactElement; readonly children: ReactElement | null }): ReactElement | null {
  if (branch.status === 'error') return failed;
  return children ?? <Loading text={loading} rows={3} />;
}

function Where({ featureId, codeRefs, work, driftIssues, repository }: { readonly featureId: string; readonly codeRefs: ApiQueryState<readonly CodeRefDto[] | null>; readonly work: WorkModel; readonly driftIssues: readonly DriftIssueDto[] | null; readonly repository: string | null }): ReactElement {
  if (codeRefs.status === 'error') return <ErrorState title={`No se pudieron leer las rutas de ${featureId}`} body={errorMessage(codeRefs.error)} onRetry={codeRefs.retry} />;
  if (!codeRefs.data) return <Loading text={`Cargando las rutas de ${featureId}…`} rows={2} />;
  return <WhereBlock where={buildWhere(codeRefs.data, work, driftIssues)} repository={repository} />;
}
