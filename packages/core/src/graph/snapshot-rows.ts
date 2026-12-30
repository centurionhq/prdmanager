import type { ProjectRef } from '../project/types.js';
import type { GraphSnapshot } from './types.js';

export function groupActors(docs: GraphSnapshot['docs']): { id: string; kind: string; workOrders: string[] }[] {
  const assigned = docs.flatMap((d) => (d.actor ? [{ actor: d.actor, workOrder: d.node.id }] : []));
  const ids = [...new Set(assigned.map((a) => a.actor.id))];
  return ids.map((id) => {
    const entries = assigned.filter((a) => a.actor.id === id);
    return { id, kind: entries[0]?.actor.kind ?? 'developer', workOrders: entries.map((e) => e.workOrder) };
  });
}

/** Fingerprint mismatch (SDD-002 "Proyecto activo", ADR-002 D6): a clone/fork/worktree sharing `project.id` must not silently overwrite another checkout's partition. */
export class ProjectFingerprintMismatch extends Error {
  constructor(projectId: string, boundTo: string) {
    super(`project ${projectId} is bound to ${boundTo}; run \`prdm project claim\` if this checkout should take over`);
  }
}

/** Builds the row shape `mergeNodes` expects; `project_id` lives inside `props` so `SET n = row.props` keeps it. */
export function buildNodeRows(project: ProjectRef, docs: GraphSnapshot['docs']) {
  return docs.map((d) => ({
    id: d.node.id,
    label: d.node.label,
    props: {
      ...d.node.props,
      id: d.node.id,
      ref: d.node.id,
      project_id: project.id,
      kind: d.node.kind,
      title: d.node.title,
      body: d.node.body,
      status: d.node.status,
      tags: d.node.tags,
      tags_text: d.node.tags.join(' '),
      source_path: d.node.sourcePath,
      created_at: d.node.createdAt,
      content_hash: d.node.contentHash,
    },
  }));
}

export function buildEdgeRows(docs: GraphSnapshot['docs'], reviewNeeded: GraphSnapshot['reviewNeeded']) {
  const review = new Set(reviewNeeded.map((r) => `${r.blueprintId}>${r.featureId}`));
  return docs.flatMap((d) =>
    d.edges.map((e) => ({ from: e.from, to: e.to, type: e.type, props: e.type === 'ARCHITECTS' ? { review_needed: review.has(`${e.from}>${e.to}`) } : {} })),
  );
}
