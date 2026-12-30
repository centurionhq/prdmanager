/**
 * Nothing in the server goes out to the network but the configured providers and the single egress
 * (SDD-155, R18.5, R6.12; WO-1081). A new way out has to be added here, where a reviewer sees it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { sanitizeDesignHtml } from '../../src/design/sanitize.js';

const SRC = resolve(import.meta.dirname, '../../src');

const WAYS_OUT: [name: string, pattern: RegExp, allowed: string[]][] = [
  // `listener.ts` only listens; it is here because it imports the module.
  ['node network modules', /from ['"](?:node:)?(?:http|https|http2|net|tls|dgram|dns)(?:\/promises)?['"]|require\(['"](?:node:)?(?:http|https|net|tls|dgram|dns)/, ['net/egress.ts', 'preview/listener.ts']],
  ['network libraries', /(?:from |import\()['"](?:openai|nodemailer|undici|axios|got|ws|node-fetch|superagent|ky)(?:\/[^'"]*)?['"]/, ['agent/deepseek-client.ts', 'agent/redacting-logger.ts', 'nodemailer-mailer.ts']],
  // `remote-collab-documents.ts` only asks `prdm-collab`, on a loopback address that `env.ts` checks.
  ['global fetch or socket', /(?<![.\w])(?:await|return|=)\s*fetch\(|globalThis\.fetch|new (?:WebSocket|EventSource)\(/, ['api/keyset-page-query.ts', 'collab/remote-collab-documents.ts']],
  // `plugin-git.ts` serves a repository with `git http-backend`; it asks nothing of the outside. Both renderers
  // start a browser with no network (`bwrap --unshare-all`).
  ['child processes', /from ['"](?:node:)?child_process['"]/, ['api/plugin-git.ts', 'plugins/build-plugin-repo.ts', 'render/renderer.ts', 'render/service.ts']],
];

const sources = (readdirSync(SRC, { recursive: true }) as string[]).filter((path) => path.endsWith('.ts')).map((path) => ({ path: relative(SRC, join(SRC, path)), code: readFileSync(join(SRC, path), 'utf8') }));

describe('ways out of the server (WO-1081)', () => {
  test.each(WAYS_OUT)('only the known files use %s', (_name, pattern, allowed) => {
    const users = sources.filter(({ code }) => pattern.test(code)).map(({ path }) => path);

    expect(users.filter((path) => !allowed.includes(path))).toEqual([]);
  });

  test('the guard sees the files it allows, so it is not blind', () => {
    for (const [, pattern] of WAYS_OUT.slice(0, 2)) expect(sources.some(({ code }) => pattern.test(code))).toBe(true);
    expect(sources.length).toBeGreaterThan(100);
  });

  test('imported content brings no telemetry: nothing in it can call home', () => {
    const tracked = `<html><head><script src="https://t.test/a.js"></script><link rel="preconnect" href="https://t.test"><link rel="dns-prefetch" href="//t.test">
<style>@import 'https://t.test/f.css'; body{background:url(https://t.test/b.gif)}</style></head><body><img src="https://t.test/pixel.gif" width="1"><a href="/x" ping="https://t.test/p">x</a>
<noscript><img src="https://t.test/n.gif"></noscript><video src="https://t.test/v"></video><object data="https://t.test/o"></object></body></html>`;

    expect(sanitizeDesignHtml(tracked, 'index.html')).not.toContain('t.test');
  });
});
