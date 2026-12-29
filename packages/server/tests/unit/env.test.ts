import { describe, expect, test } from 'vitest';
import { DEFAULT_SERVER_PORT, ServerEnvError, resolveServerEnv } from '../../src/env.js';

const VALID_RAW_ENV: NodeJS.ProcessEnv = {
  PRDM_PUBLIC_URL: 'https://app.example.test',
  BETTER_AUTH_SECRET: 'a'.repeat(32),
  DATABASE_URL: 'postgres://prdm_app:secret@127.0.0.1:55433/prdm',
  PRDM_TRUSTED_ORIGINS: 'https://app.example.test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1025',
  SMTP_FROM: 'prdm <no-reply@example.test>',
  NEO4J_PASSWORD: 'test-password',
};

describe('resolveServerEnv', () => {
  test('turns the document review on only when asked with 1', () => {
    expect(resolveServerEnv({ ...VALID_RAW_ENV, PRDM_AGENT_DOCUMENT_REVIEW: '1' }).documentReview).toBe(true);
    expect(resolveServerEnv({ ...VALID_RAW_ENV, PRDM_AGENT_DOCUMENT_REVIEW: 'true' }).documentReview).toBe(false);
  });

  test('reads where connectors may go and their key, and refuses a key of another size', () => {
    const env = resolveServerEnv({ ...VALID_RAW_ENV, PRDM_CONNECTOR_ALLOWED_HOSTS: 'a.test, b.test', PRDM_CONNECTOR_KEY: 'a1'.repeat(32) });

    expect(env.connectors).toEqual({ allowedHosts: ['a.test', 'b.test'], key: 'a1'.repeat(32) });
    expect(resolveServerEnv({ ...VALID_RAW_ENV, PRDM_CONNECTOR_KEY: '' }).connectors?.key).toBeUndefined();
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, PRDM_CONNECTOR_KEY: 'abc' })).toThrow(/PRDM_CONNECTOR_KEY/);
  });

  test('parses a minimal valid environment with defaults', () => {
    const env = resolveServerEnv(VALID_RAW_ENV);
    expect(env).toEqual({
      nodeEnv: 'development',
      serverPort: DEFAULT_SERVER_PORT,
      publicUrl: 'https://app.example.test',
      betterAuthSecret: 'a'.repeat(32),
      databaseUrl: 'postgres://prdm_app:secret@127.0.0.1:55433/prdm',
      databaseMaxConnections: 20,
      trustedOrigins: ['https://app.example.test'],
      designJobs: { perDay: 20, concurrency: 1 },
      designCritique: { maxRounds: 2, maxTokens: 200_000 },
      designRenderer: {},
      connectors: { allowedHosts: [], key: undefined },
      trustProxy: false,
      collabMaxPayloadBytes: 1_048_576,
      collabLimits: {
        maxRenderedBytes: 512 * 1024,
        maxEncodedStateBytes: 20 * 1024 * 1024,
        maxConnectionsPerUser: 20,
        maxConnectionsPerDocument: 50,
        maxUpdatesPerSecPerUser: 30,
        maxUpdatesPerSecPerDocument: 100,
      },
      smtp: { host: '127.0.0.1', port: 1025, secure: false, from: 'prdm <no-reply@example.test>' },
      deepseek: undefined,
      documentReview: false,
      renderer: true,
      imports: { allowedHosts: [], githubToken: undefined, figmaToken: undefined, credentialOrgs: [] },
      agentQuotas: { dailyTokensPerOrg: 600_000, dailyDesignTokensPerOrg: 1_000_000, dailyTokensGlobal: 2_000_000, rpmPerUser: 10, reservationTokens: { chat: 160_000, design: 250_000 } },
      neo4j: { uri: 'neo4j://127.0.0.1:7687', username: 'neo4j', password: 'test-password', database: 'neo4j' },
    });
  });

  test('agent quotas are configurable and default to the values in .env.example (design and reservations: ADR-012 D13)', () => {
    expect(resolveServerEnv(VALID_RAW_ENV).agentQuotas).toEqual({ dailyTokensPerOrg: 600_000, dailyDesignTokensPerOrg: 1_000_000, dailyTokensGlobal: 2_000_000, rpmPerUser: 10, reservationTokens: { chat: 160_000, design: 250_000 } });
    expect(
      resolveServerEnv({
        ...VALID_RAW_ENV,
        PRDM_AGENT_DAILY_TOKENS_PER_ORG: '1000',
        PRDM_AGENT_DAILY_TOKENS_GLOBAL: '5000',
        PRDM_AGENT_RPM_PER_USER: '3',
        PRDM_AGENT_DAILY_DESIGN_TOKENS_PER_ORG: '2000',
        PRDM_AGENT_CHAT_RESERVATION_TOKENS: '300',
        PRDM_AGENT_DESIGN_RESERVATION_TOKENS: '400',
      }).agentQuotas,
    ).toEqual({ dailyTokensPerOrg: 1000, dailyDesignTokensPerOrg: 2000, dailyTokensGlobal: 5000, rpmPerUser: 3, reservationTokens: { chat: 300, design: 400 } });
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, PRDM_AGENT_RPM_PER_USER: '0' })).toThrow(/PRDM_AGENT_RPM_PER_USER/);
  });

  test.each([
    ['PRDM_AGENT_CHAT_RESERVATION_TOKENS', { PRDM_AGENT_CHAT_RESERVATION_TOKENS: '600001' }],
    ['PRDM_AGENT_CHAT_RESERVATION_TOKENS', { PRDM_AGENT_DAILY_TOKENS_GLOBAL: '159999' }],
    ['PRDM_AGENT_DESIGN_RESERVATION_TOKENS', { PRDM_AGENT_DESIGN_RESERVATION_TOKENS: '1000001' }],
    ['PRDM_AGENT_DESIGN_RESERVATION_TOKENS', { PRDM_AGENT_DAILY_TOKENS_GLOBAL: '200000' }],
  ])('refuses to start when %s can never fit under the daily limits (%o)', (name, overrides) => {
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, ...overrides })).toThrow(new RegExp(name));
  });

  test('passes through NODE_ENV production and test, defaulting anything else to development', () => {
    expect(resolveServerEnv({ ...VALID_RAW_ENV, NODE_ENV: 'production' }).nodeEnv).toBe('production');
    expect(resolveServerEnv({ ...VALID_RAW_ENV, NODE_ENV: 'test' }).nodeEnv).toBe('test');
    expect(resolveServerEnv({ ...VALID_RAW_ENV, NODE_ENV: 'staging' }).nodeEnv).toBe('development');
  });

  test('parses PRDM_SERVER_PORT and rejects out-of-range or non-integer values', () => {
    expect(resolveServerEnv({ ...VALID_RAW_ENV, PRDM_SERVER_PORT: '8080' }).serverPort).toBe(8080);
    for (const value of ['0', '65536', 'abc', '3.5', '-1']) {
      expect(() => resolveServerEnv({ ...VALID_RAW_ENV, PRDM_SERVER_PORT: value })).toThrow(ServerEnvError);
    }
  });

  test('requires PRDM_PUBLIC_URL to be a valid absolute URL', () => {
    const { PRDM_PUBLIC_URL: _omit, ...withoutPublicUrl } = VALID_RAW_ENV;
    expect(() => resolveServerEnv(withoutPublicUrl)).toThrow(/PRDM_PUBLIC_URL/);
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, PRDM_PUBLIC_URL: 'not-a-url' })).toThrow(/PRDM_PUBLIC_URL/);
  });

  test('requires BETTER_AUTH_SECRET to be at least 32 bytes', () => {
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, BETTER_AUTH_SECRET: 'a'.repeat(31) })).toThrow(/BETTER_AUTH_SECRET/);
    expect(resolveServerEnv({ ...VALID_RAW_ENV, BETTER_AUTH_SECRET: 'a'.repeat(32) }).betterAuthSecret).toHaveLength(32);
  });

  test('requires DATABASE_URL to be a postgres connection string', () => {
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, DATABASE_URL: 'mysql://x/y' })).toThrow(/DATABASE_URL/);
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
  });

  test('WO-246: PRDM_DATABASE_MAX_CONNECTIONS defaults to 20 and is respected when set', () => {
    expect(resolveServerEnv(VALID_RAW_ENV).databaseMaxConnections).toBe(20);
    expect(resolveServerEnv({ ...VALID_RAW_ENV, PRDM_DATABASE_MAX_CONNECTIONS: '50' }).databaseMaxConnections).toBe(50);
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, PRDM_DATABASE_MAX_CONNECTIONS: '0' })).toThrow(/PRDM_DATABASE_MAX_CONNECTIONS/);
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, PRDM_DATABASE_MAX_CONNECTIONS: 'not-a-number' })).toThrow(/PRDM_DATABASE_MAX_CONNECTIONS/);
  });

  test('parses PRDM_TRUSTED_ORIGINS as a comma-separated list and rejects wildcards', () => {
    expect(resolveServerEnv({ ...VALID_RAW_ENV, PRDM_TRUSTED_ORIGINS: 'https://a.test, https://b.test' }).trustedOrigins).toEqual([
      'https://a.test',
      'https://b.test',
    ]);
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, PRDM_TRUSTED_ORIGINS: 'https://*.example.test' })).toThrow(/wildcard/);
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, PRDM_TRUSTED_ORIGINS: '' })).toThrow(ServerEnvError);
  });

  test('PRDM_TRUST_PROXY defaults to false and only accepts "0"/"1"', () => {
    expect(resolveServerEnv(VALID_RAW_ENV).trustProxy).toBe(false);
    expect(resolveServerEnv({ ...VALID_RAW_ENV, PRDM_TRUST_PROXY: '1' }).trustProxy).toBe(true);
    expect(resolveServerEnv({ ...VALID_RAW_ENV, PRDM_TRUST_PROXY: '0' }).trustProxy).toBe(false);
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, PRDM_TRUST_PROXY: 'yes' })).toThrow(ServerEnvError);
  });

  test('requires SMTP_HOST, SMTP_PORT and SMTP_FROM', () => {
    const { SMTP_HOST: _h, ...withoutHost } = VALID_RAW_ENV;
    expect(() => resolveServerEnv(withoutHost)).toThrow(/SMTP_HOST/);
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, SMTP_PORT: 'abc' })).toThrow(/SMTP_PORT/);
    const { SMTP_FROM: _f, ...withoutFrom } = VALID_RAW_ENV;
    expect(() => resolveServerEnv(withoutFrom)).toThrow(/SMTP_FROM/);
  });

  test('requires NEO4J_PASSWORD; NEO4J_URI/USERNAME/DATABASE default to the local dev instance', () => {
    const { NEO4J_PASSWORD: _p, ...withoutPassword } = VALID_RAW_ENV;
    expect(() => resolveServerEnv(withoutPassword)).toThrow(/NEO4J_PASSWORD/);

    const env = resolveServerEnv({ ...VALID_RAW_ENV, NEO4J_URI: 'neo4j://graph.example.test:7687', NEO4J_USERNAME: 'app', NEO4J_DATABASE: 'prdm' });
    expect(env.neo4j).toEqual({ uri: 'neo4j://graph.example.test:7687', username: 'app', password: 'test-password', database: 'prdm' });
  });

  test('leaves deepseek undefined when DEEPSEEK_API_KEY is absent, populated when present', () => {
    expect(resolveServerEnv(VALID_RAW_ENV).deepseek).toBeUndefined();
    expect(resolveServerEnv({ ...VALID_RAW_ENV, DEEPSEEK_API_KEY: 'sk-test' }).deepseek).toEqual({
      apiKey: 'sk-test',
      baseUrl: undefined,
      model: undefined,
    });
    expect(resolveServerEnv({ ...VALID_RAW_ENV, DEEPSEEK_API_KEY: 'sk-test', DEEPSEEK_MODEL: 'deepseek-v4-flash' }).deepseek?.model).toBe(
      'deepseek-v4-flash',
    );
  });

  test('collects every failing field into a single ServerEnvError message', () => {
    try {
      resolveServerEnv({});
      expect.unreachable('resolveServerEnv({}) must throw');
    } catch (err) {
      expect(err).toBeInstanceOf(ServerEnvError);
      const message = (err as Error).message;
      expect(message).toMatch(/PRDM_PUBLIC_URL/);
      expect(message).toMatch(/BETTER_AUTH_SECRET/);
      expect(message).toMatch(/DATABASE_URL/);
      expect(message).toMatch(/PRDM_TRUSTED_ORIGINS/);
      expect(message).toMatch(/SMTP_HOST/);
    }
  });
});

describe('the critique of a generated design (PRD-046 R4.7)', () => {
  test('is on unless it is switched off', () => {
    expect(resolveServerEnv(VALID_RAW_ENV).designCritique).toEqual({ maxRounds: 2, maxTokens: 200_000 });
    expect(resolveServerEnv({ ...VALID_RAW_ENV, PRDM_DESIGN_CRITIQUE: 'off' }).designCritique).toBeUndefined();
  });

  test('takes its own rounds and tokens, within bounds', () => {
    expect(resolveServerEnv({ ...VALID_RAW_ENV, PRDM_DESIGN_CRITIQUE_ROUNDS: '3', PRDM_DESIGN_CRITIQUE_TOKENS: '90000' }).designCritique).toEqual({ maxRounds: 3, maxTokens: 90_000 });
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, PRDM_DESIGN_CRITIQUE_ROUNDS: '50' })).toThrow('PRDM_DESIGN_CRITIQUE_ROUNDS');
    expect(() => resolveServerEnv({ ...VALID_RAW_ENV, PRDM_DESIGN_CRITIQUE: 'maybe' })).toThrow('PRDM_DESIGN_CRITIQUE');
  });

  test('importing connects nowhere unless hosts are listed, and tokens are only for the listed organizations', () => {
    expect(resolveServerEnv({ ...VALID_RAW_ENV, PRDM_IMPORT_ALLOWED_HOSTS: ' api.github.com, site.test ,', PRDM_IMPORT_FIGMA_TOKEN: 't', PRDM_IMPORT_CREDENTIAL_ORGS: 'acme' }).imports).toEqual({
      allowedHosts: ['api.github.com', 'site.test'],
      figmaToken: 't',
      githubToken: undefined,
      credentialOrgs: ['acme'],
    });
  });
});

describe('the renderer the reviewer looks through (SDD-165)', () => {
  test('is on unless it is switched off, and takes a browser of its own', () => {
    expect(resolveServerEnv(VALID_RAW_ENV).designRenderer).toEqual({ browserPath: undefined });
    expect(resolveServerEnv({ ...VALID_RAW_ENV, PRDM_DESIGN_RENDERER_BROWSER: '/opt/chrome-headless-shell' }).designRenderer).toEqual({ browserPath: '/opt/chrome-headless-shell' });
    expect(resolveServerEnv({ ...VALID_RAW_ENV, PRDM_DESIGN_RENDERER: 'off' }).designRenderer).toBeUndefined();
  });
});
