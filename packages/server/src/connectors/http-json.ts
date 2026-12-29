/**
 * The HTTP JSON connector (SDD-156, WO-1102): one GET of the address an administrator saved, through the
 * only way out there is (`net/egress.ts`: listed hosts, public addresses, https, size and time caps). No
 * redirect is followed, so the credential and the request reach that destination and no other. The source
 * is asked at most once per interval, whoever asks; in between, what it said last is what there is.
 */
import { DATA_LIMITS } from '@prdm/contracts';
import { createTenantDb, type ConnectorClaim, type ConnectorRecord } from '@prdm/db';
import type { Pool } from 'pg';
import type { ServerEnv } from '../env.js';
import { createEgress, type Egress, type EgressOptions } from '../net/egress.js';
import { createSecretBox, type SecretBox } from './secrets.js';

export interface ConnectorReading {
  /** `null` when there is nothing to show: never asked, or the last try failed. */
  data: unknown;
  fetchedAt: string | null;
  failed: boolean;
  /** `true` when this call asked the source; `false` when its interval had not passed. */
  asked: boolean;
}

export const secretBinding = (projectId: string, connectorId: string) => `${projectId}:${connectorId}`;

export function createConnectorEgress(env: ServerEnv, log?: EgressOptions['log']): Egress {
  return createEgress({ allowedHosts: env.connectors?.allowedHosts, maxBytes: DATA_LIMITS.maxResponseBytes, maxRedirects: 0, timeoutMs: 8_000, log });
}

export interface ConnectorFetcher {
  egress: Egress;
  secrets: SecretBox | undefined;
  read(orgId: string, projectId: string, connector: ConnectorRecord): Promise<ConnectorReading>;
}

export function createConnectorFetcher({ pool, egress, secrets = undefined, now = () => new Date() }: { pool: Pool; egress: Egress; secrets?: SecretBox; now?: () => Date }): ConnectorFetcher {
  const repo = (orgId: string) => createTenantDb(pool).forOrg(orgId).connectors;

  /** Asks what the claim says, not what a record listed earlier said: the two travel together. */
  async function ask(projectId: string, connectorId: string, { url, secret: sealed }: ConnectorClaim): Promise<unknown> {
    // A source that needs a credential is not asked without it.
    if (sealed && !secrets) throw new Error('the credential cannot be read');
    const response = await egress.get(url, {
      maxBytes: DATA_LIMITS.maxResponseBytes,
      headers: { accept: 'application/json', 'user-agent': 'centurion-connector' },
      secretHeaders: sealed ? { authorization: `Bearer ${secrets!.open(sealed, secretBinding(projectId, connectorId))}` } : undefined,
    });
    const data: unknown = JSON.parse(response.body.toString('utf8'));
    if (typeof data !== 'object' || data === null) throw new Error('the source answered no object');
    return data;
  }

  const reading = (record: ConnectorRecord | null, asked: boolean): ConnectorReading => {
    const failed = Boolean(record?.lastFailureAt);
    return { data: failed ? null : (record?.cachedData ?? null), fetchedAt: record?.lastSuccessAt?.toISOString() ?? null, failed, asked };
  };

  return {
    egress,
    secrets,
    async read(orgId, projectId, connector) {
      const connectors = repo(orgId);
      const at = now();
      const claim = await connectors.claimRefresh(projectId, connector.id, at);
      if (!claim) return reading(await connectors.find(projectId, connector.id), false);
      try {
        await connectors.recordSuccess(projectId, connector.id, claim, await ask(projectId, connector.id, claim), at);
      } catch {
        await connectors.recordFailure(projectId, connector.id, claim, at);
      }
      return reading(await connectors.find(projectId, connector.id), true);
    },
  };
}

export function connectorFetcherFrom(pool: Pool, env: ServerEnv, egress: Egress = createConnectorEgress(env)): ConnectorFetcher {
  return createConnectorFetcher({ pool, egress, secrets: createSecretBox(env.connectors?.key) });
}
