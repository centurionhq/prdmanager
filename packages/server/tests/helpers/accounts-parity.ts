/**
 * WO-1355/WO-1356 (SDD-176): drives the account routes of this server and of the gateway with the same requests,
 * each side over its own rows, and keeps a transcript of answers, audit rows and mails in which what differs from
 * side to side (ids, secrets, dates, names of the fixtures) is replaced by its order of appearance.
 */
import { createMemberFixture, createOrganizationFixture, createProjectFixture } from '@prdm/testkit';
import { viaNetwork, type SmtpSink } from './auth-parity.js';
import { csrfHandshake } from './csrf.js';
import { seedUser } from './seed-auth.js';
import type { GatewayParity, ParityUser } from './gateway-parity.js';

const COMPARED = ['content-type', 'cache-control', 'x-content-type-options', 'referrer-policy', 'strict-transport-security'];

export interface Send {
  json?: unknown;
  raw?: string;
  cookie?: string;
  headers?: Record<string, string>;
  /** No cookie and no CSRF token: what a program with an API token sends. */
  bare?: boolean;
}

export interface Answer {
  status: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  cookies: string[];
}

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface AccountsSide {
  name: 'node' | 'rust';
  transcript: unknown[];
  /** `value` reads as `<label>` in the transcript. */
  alias<T extends string>(value: T, label: string): T;
  send(label: string, method: string, url: string, options?: Send): Promise<Answer>;
  /** An organization with its owner, admin and member. */
  organization(): Promise<{ id: string; slug: string; owner: ParityUser; admin: ParityUser; member: ParityUser }>;
  user(orgId: string, role: 'owner' | 'admin' | 'member', label: string): Promise<ParityUser>;
  project(orgId: string, label: string): ReturnType<typeof createProjectFixture>;
  /** Adds the audit rows of the organization to the transcript. */
  audit(label: string, orgId: string): Promise<void>;
  /** Adds what a query answers to the transcript. */
  rows(label: string, sql: string, values?: unknown[]): Promise<any[]>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** The mails sent since the last call, also added to the transcript. */
  mails(label: string): Mail[];
}

export function accountsSides(parity: GatewayParity, sink: SmtpSink) {
  let scenarios = 0;
  let signIns = 0;

  function side(name: 'node' | 'rust', network: number): AccountsSide {
    const transcript: unknown[] = [];
    const aliases = new Map<string, string>();
    const seen = new Map<string, string>();
    const named = (kind: string, value: string): string => {
      if (!seen.has(value)) seen.set(value, `<${kind}${seen.size}>`);
      return seen.get(value)!;
    };
    const normalize = (value: unknown): unknown => {
      let text = JSON.stringify(value ?? null).replace(/\.[A-Za-z0-9%]{40,}%3D/g, '.<signature>');
      for (const [from, to] of [...aliases].sort((a, b) => b[0].length - a[0].length)) text = text.replaceAll(from, to);
      return JSON.parse(
        text
          .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, '<date>')
          .replace(/#s=[A-Za-z0-9_-]{43}/g, '#s=<secret>')
          .replace(/prdm_(pat|ci)_[0-9a-f]{18}(\.[A-Za-z0-9_-]{43})?/g, (token) => `<${token.startsWith('prdm_pat_') ? 'pat' : 'ci'}${token.includes('.') ? ' with secret' : ''}>`)
          .replace(/prj_[0-9a-f]{16}/g, (id) => named('graph', id))
          .replace(/[0-9a-f-]{36}(@)example\.test/g, (email) => named('email', email.toLowerCase()))
          .replace(/(user_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => named('uuid', id))
          .replace(/(?<![A-Za-z0-9])[A-Za-z0-9]{32}(?![A-Za-z0-9])/g, (id) => named('id', id)),
      ) as unknown;
    };
    const alias = <T extends string>(value: T, label: string): T => {
      aliases.set(value, `<${label}>`);
      return value;
    };

    let step = 0;
    let csrf: Record<string, string> | undefined;
    let mailed = (name === 'node' ? parity.mailer.messages : sink.mails).length;
    const host = new URL(parity.env.publicUrl).host;

    async function user(orgId: string, role: 'owner' | 'admin' | 'member', label: string): Promise<ParityUser> {
      const seeded = await seedUser(parity.env, parity.pg.appPool);
      // Signing up leaves a session behind.
      await parity.pg.ownerPool.query(`DELETE FROM "session" WHERE "userId" = $1`, [seeded.id]);
      await createMemberFixture(parity.pg, { organizationId: orgId, userId: seeded.id, role });
      // An address of its own: the sign-in limit counts by address.
      signIns += 1;
      const res = await parity.app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: seeded.email, password: 'correct-horse-battery-staple' }, headers: { host, 'x-forwarded-for': `172.16.${Math.floor(signIns / 250)}.${signIns % 250}` } });
      alias(seeded.id, label);
      alias(seeded.email, `${label}@`);
      return { id: seeded.id, cookie: [res.headers['set-cookie']].flat()[0]!.split(';')[0]! };
    }

    return {
      name,
      transcript,
      alias,
      user,
      async organization() {
        scenarios += 1;
        const org = await createOrganizationFixture(parity.pg, { name: 'Acme', slug: `acme-${name}-${scenarios}` });
        alias(org.id, 'org');
        alias(org.slug, 'slug');
        return { id: org.id, slug: org.slug, owner: await user(org.id, 'owner', 'owner'), admin: await user(org.id, 'admin', 'admin'), member: await user(org.id, 'member', 'member') };
      },
      async project(orgId, label) {
        scenarios += 1;
        const project = await createProjectFixture(parity.pg, { orgId, name: label, slug: `${label}-${scenarios}` });
        alias(project.id, label);
        alias(project.slug, `${label}-slug`);
        alias(project.graphProjectId, `${label}-graph`);
        return project;
      },
      async send(label, method, url, { json, raw, cookie, headers = {}, bare = false } = {}) {
        step += 1;
        csrf ??= (await csrfHandshake(parity.app, { host }, parity.env.publicUrl)).headers;
        const body = raw ?? (json === undefined ? undefined : JSON.stringify(json));
        const all: Record<string, string> = {
          host,
          ...(bare ? {} : { origin: csrf['origin']!, 'x-csrf-token': csrf['x-csrf-token']!, cookie: [cookie, csrf['cookie']].filter(Boolean).join('; ') }),
          // One address per step, the same on both sides: the limits count by address.
          'x-forwarded-for': `10.${network}.0.${step}`,
          'user-agent': 'parity',
          ...(json === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        };
        let status: number;
        let got: Record<string, unknown>;
        let text: string;
        if (name === 'node') {
          const res = await parity.app.inject({ method: method as 'POST', url, headers: all, ...(body === undefined ? {} : { payload: body }) });
          [status, got, text] = [res.statusCode, res.headers, res.body];
        } else {
          const res = await viaNetwork(parity.base, method, url, all, body);
          [status, got, text] = [res.status, res.headers, res.text];
        }
        const answer: Answer = {
          status,
          body: text && String(got['content-type']).startsWith('application/json') ? (JSON.parse(text) as unknown) : text,
          cookies: [got['set-cookie'] ?? []].flat().map(String),
        };
        transcript.push(
          normalize({
            label,
            ...answer,
            // The CSRF cookie belongs to the handshake, not to the route.
            headers: Object.fromEntries(COMPARED.map((header) => [header, got[header]?.toString()])),
            retry: got['retry-after'] !== undefined,
          }),
        );
        return answer;
      },
      async audit(label, orgId) {
        await this.rows(label, `SELECT actor_type, actor_id, action, target, project_id, metadata, ip, user_agent FROM audit_log WHERE org_id = $1 ORDER BY created_at, action, target`, [orgId]);
      },
      async rows(label, sql, values = []) {
        const { rows } = await parity.pg.ownerPool.query(sql, values);
        transcript.push(normalize({ label, rows }));
        return rows;
      },
      mails(label) {
        const all = name === 'node' ? parity.mailer.messages : sink.mails;
        const fresh = all.slice(mailed).map(({ to, subject, text }) => ({ to, subject, text: text.trimEnd() }));
        mailed = all.length;
        transcript.push(normalize({ label, mails: fresh }));
        return fresh;
      },
    };
  }

  /** The same requests against both, and the two transcripts are one. */
  return async function same(scenario: (s: AccountsSide) => Promise<void>): Promise<void> {
    scenarios += 1;
    const network = scenarios % 250;
    const node = side('node', network);
    await scenario(node);
    const rust = side('rust', network);
    await scenario(rust);
    const { expect } = await import('vitest');
    expect(rust.transcript).toEqual(node.transcript);
  };
}
