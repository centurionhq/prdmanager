/** WO-1252: the FalkorDB image's defaults lose or truncate data, so the configuration is pinned here. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

interface Service {
  image: string;
  ports: string[];
  environment: Record<string, string>;
  healthcheck?: unknown;
  restart: string;
  mem_limit: string;
  volumes?: string[];
  tmpfs?: string[];
  profiles?: string[];
}

const compose = parse(readFileSync(resolve(import.meta.dirname, '../../../../docker-compose.yml'), 'utf8'), { merge: true }) as {
  services: Record<string, Service>;
};

describe.each(['falkordb', 'falkordb-test'])('docker-compose.yml: %s', (name) => {
  const service = () => compose.services[name]!;

  test('pins the image and publishes on loopback only', () => {
    expect(service().image).toMatch(/^falkordb\/falkordb:6\.4\.1@sha256:[0-9a-f]{64}$/);
    expect(service().ports).toHaveLength(1);
    expect(service().ports[0]).toMatch(/^127\.0\.0\.1:/);
  });

  test('requires a password, keeps an AOF, caps memory and never truncates a result', () => {
    const env = service().environment;
    expect(env.VALKEY_ARGS).toMatch(/--requirepass \$\{FALKORDB_PASSWORD:\?/);
    expect(env.VALKEY_ARGS).toContain('--appendonly yes');
    expect(env.FALKORDB_ARGS).toContain('RESULTSET_SIZE -1');
    expect(env.FALKORDB_ARGS).toMatch(/TIMEOUT_DEFAULT [1-9]\d* TIMEOUT_MAX [1-9]\d*/);
    expect(env.FALKORDB_ARGS).toMatch(/QUERY_MEM_CAPACITY [1-9]\d*/);
    expect(env.BROWSER).toBe('0');
    expect(service().mem_limit).toBeTruthy();
  });
});

test('the development instance is always on and keeps its data', () => {
  const service = compose.services.falkordb!;
  expect(service.profiles).toBeUndefined();
  expect(service.restart).toBe('unless-stopped');
  expect(service.volumes).toContain('falkordb-data:/var/lib/falkordb/data');
});

test.each(['falkordb-test', 'postgres-test'])('the shared test service %s is always on', (name) => {
  expect(compose.services[name]!.restart).toBe('unless-stopped');
});
