#!/usr/bin/env node
import process from 'node:process';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { AuthoringService, discoverProjectRoot, DraftStore, Engine, loadConfig, FalkorGraphDatabase } from '@prdm/core';
import { createPrdmServer } from './create.js';
import { assertNotRemoteProject } from './remote-guard.js';

async function main(): Promise<void> {
  const root = discoverProjectRoot(process.cwd(), process.env);
  assertNotRemoteProject(root);
  const config = loadConfig(root);
  const db = FalkorGraphDatabase.connect(config.falkor);
  await db.verify();
  // ADR-002 D3: destructive migrations only run via explicit `prdm db migrate`; the server refuses to start
  // against an unknown or outdated schema instead of silently migrating (and possibly deleting data) at boot.
  await db.assertSchemaCurrent();
  const store = db.forProject(config.project);

  const engine = new Engine(config, store);
  const report = await engine.refresh();
  console.error(
    `[prdm-graph] indexed ${report.documents} document(s); ${report.issues.length} issue(s); blocking=${report.hasBlockingIssues}`,
  );

  // FR-001 / SDD-003: recovers drafts (and commit tombstones) a previous process left in `.prdm/drafts/` instead
  // of starting with an empty, in-memory-only session.
  const { store: drafts, warnings: draftWarnings } = await DraftStore.open(config.authoring, config.root);
  for (const warning of draftWarnings) console.error(`[prdm-graph] ${warning}`);
  if (drafts.list().length > 0) console.error(`[prdm-graph] recovered ${drafts.list().length} draft(s) from a previous session`);
  const authoring = new AuthoringService({ engine, drafts });
  const server = createPrdmServer({ config, store, engine, authoring });
  const transport = new StdioServerTransport();

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    await server.close();
    await db.close();
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  transport.onclose = () => void shutdown();

  await server.connect(transport);
}

main().catch((err: unknown) => {
  console.error('[prdm-graph] fatal error:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
