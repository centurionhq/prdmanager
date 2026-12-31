/**
 * «¿Qué se hizo?»: the outcome in words and the orders grouped by it, a few rows per group and the rest
 * behind their count.
 */
import type { ReactElement } from 'react';
import { Link } from 'react-router';
import { formatDate } from '../../lib/format-date.js';
import { toPlainTitle } from '../../lib/wo-title.js';
import { ShaRef } from '../ShaRef/ShaRef.js';
import { FeatureState } from '../FeatureTree/FeatureMarks.js';
import { Absence } from './Block.js';
import { orderCounts, type OrderItem, type WorkModel } from './detail-model.js';
import { FoldedList } from './FoldedList.js';
import type { DetailLinks } from './links.js';
import { arbolMessages } from '../../routes/arbol/arbol.messages.js';
import styles from './FeatureDetail.module.css';

const SHORT_SHA = 7;

interface RowProps {
  readonly links: DetailLinks;
  readonly repository: string | null;
}

function OrderRow({ order, links, repository }: RowProps & { readonly order: OrderItem }): ReactElement {
  const t = arbolMessages();
  return (
    <div className={styles.order}>
      <div className={styles.orderHead}>
        <Link className={`id ${styles.orderId}`} to={links.document(order.id)}>
          {order.id}
        </Link>
        <FeatureState kind="WO" status={order.status} />
        {order.date ? <span className={styles.meta}>{formatDate(order.date)}</span> : null}
        {order.group === 'open' && order.assignedTo ? <span className={styles.meta}>{order.assignedTo}</span> : null}
        {order.commitSha ? <ShaRef sha={order.commitSha} shortLength={SHORT_SHA} repository={repository} /> : <span className={styles.noCommit}>{t.noRecordedCommit}</span>}
        {order.declared ? <span className={styles.meta}>{t.declared}</span> : null}
        {order.commitCount > 1 ? <span className={styles.meta}>{t.latestOf(order.commitCount)}</span> : null}
      </div>
      <p className={styles.message}>{order.commitSubject ? `«${order.commitSubject}»` : toPlainTitle(order.title)}</p>
      {order.group === 'discarded' && order.archiveReason !== undefined ? <p className={styles.reason}>{order.archiveReason ?? t.noReason}</p> : null}
    </div>
  );
}

function Group({ title, orders, ...row }: RowProps & { readonly title: string; readonly orders: readonly OrderItem[] }): ReactElement | null {
  if (orders.length === 0) return null;
  return (
    <>
      <h4 className={styles.label}>
        {title} <span className={styles.meta}>{orders.length}</span>
      </h4>
      <FoldedList items={orders} getKey={(order) => order.id} counted={arbolMessages().orderCount} className={styles.timeline}>
        {(order) => <OrderRow order={order} {...row} />}
      </FoldedList>
    </>
  );
}

export function WorkBlock({ featureId, work, links, repository }: RowProps & { readonly featureId: string; readonly work: WorkModel }): ReactElement {
  const t = arbolMessages();
  if (work.total === 0) {
    return <Absence title={t.featureWithoutOrders(featureId)} body={t.featureWithoutOrdersBody} />;
  }
  return (
    <>
      <p className={styles.outcome}>{work.outcome}</p>
      <p className={styles.meta}>{orderCounts(work)}</p>
      <Group title={t.doneGroup} orders={work.done} links={links} repository={repository} />
      <Group title={t.discardedGroup} orders={work.discarded} links={links} repository={repository} />
      <Group title={t.openGroup} orders={work.open} links={links} repository={repository} />
      {work.commits.length > 0 ? (
        <>
          <h4 className={styles.label}>{t.commits}</h4>
          <FoldedList items={work.commits} getKey={(commit) => commit.sha} counted={t.commitCount} initial={0}>
            {(commit) => (
              <div className={styles.orderHead}>
                <ShaRef sha={commit.sha} shortLength={SHORT_SHA} repository={repository} />
                <span className={styles.message}>{commit.subject}</span>
                {commit.declared ? <span className={styles.meta}>{t.declared}</span> : null}
                {commit.date ? <span className={styles.meta}>{formatDate(commit.date)}</span> : null}
              </div>
            )}
          </FoldedList>
        </>
      ) : null}
    </>
  );
}
