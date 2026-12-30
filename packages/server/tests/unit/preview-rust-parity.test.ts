/**
 * PRD-050 R6 (WO-1362): the preview in Rust serves the bridge, the headers and the signed links of Node.
 * This writes them down and fails when the committed files no longer say what Node does;
 * `cargo test -p prdm-server --test preview` holds Rust to the same files. After a change on the Node side:
 * `UPDATE_PARITY=1 npx vitest run preview-rust-parity`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { busyPage, withBridge } from '../../src/preview/bridge.js';
import { previewContentSecurityPolicy, previewHeaders } from '../../src/preview/listener.js';
import { signPreviewToken } from '../../src/preview/token.js';

const RUST = resolve(import.meta.dirname, '../../../../crates/server');
const NONCE = '__PRDM_NONCE__';
const APP = 'http://app.prdm.invalid';
const SECRET = 'parity-secret-parity-secret-parity';
const CLAIMS = { org: 'acme', project: 'tienda', design: '00000000-0000-4000-8000-000000000001', revision: 3, user: 'u1' };

function held(path: string, content: string): void {
  if (process.env.UPDATE_PARITY) writeFileSync(join(RUST, path), content);
  expect(readFileSync(join(RUST, path), 'utf8')).toBe(content);
}

test('Rust serves what Node serves of a preview', () => {
  held('src/preview/bridge.html', `${withBridge('', { nonce: NONCE, appOrigin: APP, at: 0 })}\n`);
  held('src/preview/busy.html', `${busyPage({ nonce: NONCE, appOrigin: APP, retryAfter: 1 })}\n`);
  const links = [CLAIMS, { ...CLAIMS, pinned: true as const }].map((claims) => signPreviewToken(claims, SECRET, 1_000));
  const headers = previewHeaders('abcdefgh12345678', APP);
  expect(headers['Content-Security-Policy']).toBe(previewContentSecurityPolicy('abcdefgh12345678', APP));
  held('tests/fixtures/preview.json', `${JSON.stringify({ secret: SECRET, claims: CLAIMS, links, headers }, null, 2)}\n`);
});
