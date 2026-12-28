/** Importing chosen files of a GitHub repository, read only (SDD-155; WO-1083). */
import { describe, expect, test } from 'vitest';
import { importFromRepository } from '../../src/import/repository.js';
import { fakeEgress } from '../helpers/egress.js';

const api = (path: string) => `https://api.github.com/repos/acme/web/contents/${path}`;
const REPO = {
  [api('src/index.html')]: { body: '<!doctype html><html><head><link rel="stylesheet" href="tokens.css"><script>x()</script></head><body>Hola<img src="https://t.test/p"></body></html>' },
  [api('src/tokens.css')]: { body: ':root{--a:red;background:url(https://t.test/b)}' },
  [api('src/logo.svg')]: { body: '<svg><script>x()</script><rect/></svg>' },
  [api('docs/.hidden/t%20k.json')]: { body: '{"a":1}' },
};
const repo = (paths: string[], over: object = {}) => ({ repository: 'acme/web', paths, ...over });

describe('import from a repository (WO-1083)', () => {
  test('reads each chosen file, cleans it and names it as a design file', async () => {
    const { egress, requests } = fakeEgress(REPO);

    const imported = await importFromRepository(egress, repo(['src/index.html', 'src/tokens.css', 'src/logo.svg', 'docs/.hidden/t k.json']));

    expect(imported.files.map((file) => file.path).sort()).toEqual(['docs/hidden/t-k.json', 'src/index.html', 'src/logo.svg', 'src/tokens.css']);
    expect(JSON.stringify(imported.files)).not.toMatch(/t\.test|<script|x\(\)/);
    expect(imported.files.find((file) => file.path === 'src/index.html')!.content).toContain('--a:red');
    expect(requests.every((request) => request.headers.accept === 'application/vnd.github.raw+json')).toBe(true);
    expect(requests.every((request) => !('authorization' in request.headers))).toBe(true);
  });

  test('without a screen it makes one that uses the stylesheets', async () => {
    const imported = await importFromRepository(fakeEgress(REPO).egress, repo(['src/tokens.css']));

    expect(imported.files.map((file) => file.path).sort()).toEqual(['index.html', 'src/tokens.css']);
    expect(imported.files.find((file) => file.path === 'index.html')!.content).toContain('href="src/tokens.css"');
  });

  test('sends the credential only when given one, only to GitHub', async () => {
    const { egress, requests } = fakeEgress(REPO);

    await importFromRepository(egress, repo(['src/tokens.css']), 'sekret');

    expect(requests[0]!.headers.authorization).toBe('Bearer sekret');
  });

  test.each([
    ['a file type that is not styles, tokens or markup', ['src/app.js'], 'unsupported_file'],
    ['a missing or private file', ['nope.css'], 'repository_not_found'],
  ])('refuses %s, without the credential in the error', async (_name, paths, code) => {
    const error = await importFromRepository(fakeEgress(REPO).egress, repo(paths), 'sekret').catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code });
    expect(String((error as Error).message)).not.toContain('sekret');
  });
});
