/** `.../connectors` and `.../designs/:designId/data` (SDD-156): the sources of live data and how fresh it is. */
import { z } from 'zod';
import { connectorSchema, dataSnapshotSchema, type Connector, type CreateConnectorInput, type DataSnapshot } from '@prdm/contracts';
import { designApiPath, projectApiPath } from './design.js';
import { parseResponse } from './parse-response.js';
import { request } from './request.js';

const listSchema = z.object({ connectors: z.array(connectorSchema), canManage: z.boolean(), httpEnabled: z.boolean(), credentialsEnabled: z.boolean() });
export type ConnectorList = z.infer<typeof listSchema>;
const oneSchema = z.object({ connector: connectorSchema });

const base = (orgSlug: string, projectSlug: string) => `${projectApiPath(orgSlug, projectSlug)}/connectors`;

export async function listConnectors(orgSlug: string, projectSlug: string): Promise<ConnectorList> {
  return parseResponse(listSchema, await request<unknown>(base(orgSlug, projectSlug)));
}

export async function saveConnector(orgSlug: string, projectSlug: string, input: CreateConnectorInput, id?: string): Promise<Connector> {
  const path = id === undefined ? base(orgSlug, projectSlug) : `${base(orgSlug, projectSlug)}/${encodeURIComponent(id)}`;
  return parseResponse(oneSchema, await request<unknown>(path, { method: id === undefined ? 'POST' : 'PUT', body: input })).connector;
}

export async function testConnector(orgSlug: string, projectSlug: string, id: string): Promise<{ connector: Connector; asked: boolean; retryAt: string | null }> {
  const body = await request<unknown>(`${base(orgSlug, projectSlug)}/${encodeURIComponent(id)}/test`, { method: 'POST' });
  return parseResponse(oneSchema.extend({ asked: z.boolean(), retryAt: z.string().nullable() }), body);
}

export async function designData(orgSlug: string, projectSlug: string, designId: string, refresh = false): Promise<DataSnapshot> {
  const body = await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/data`, refresh ? { method: 'POST' } : {});
  return parseResponse(dataSnapshotSchema, body);
}
