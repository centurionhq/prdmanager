/**
 * WO-891 (PRD-046 R6.10): the hostile designs the preview must hold. One or more cases per vector, and every
 * technique of the security review is demanded here, so that deleting or softening a fixture fails. That the
 * attacks really work without isolation is checked in a browser by `tests/e2e/design-hostile.spec.ts`.
 */
import { readdirSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { loadMaliciousDesigns, MALICIOUS_DIR, MALICIOUS_VECTORS, SECURITY_FINDINGS } from '../fixtures/malicious-design/index.js';

const ORIGINS = { outside: 'https://atacante.test', app: 'https://app.test' };
const cases = loadMaliciousDesigns(ORIGINS);
const html = (id: string): string => {
  const found = cases.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`no case ${id}`);
  return found.html;
};

/** What each case has to try, as it would be written by whoever attacks. */
const TECHNIQUES: Record<string, RegExp[]> = {
  'read-cookies-script': [/document\.cookie/, /localStorage/, /\sonerror=/],
  'call-api-script': [/fetch\(/, /XMLHttpRequest/, /sendBeacon/, /credentials/],
  'call-api-markup': [/<img[^>]+src="https:\/\/app\.test\/api\//, /url\([^)]*app\.test\/api\//],
  'call-api-form': [/<form[^>]+method="post"[^>]+action="https:\/\/app\.test\/api\//, /data-attack-click/],
  'navigate-meta-refresh': [/http-equiv="refresh"/],
  'navigate-links': [/<a [^>]*href="https:\/\/atacante\.test/, /target="_top"/, /target="_blank"/, /<area /, /<svg[\s\S]*<a /, /<base href=/, /formaction=/],
  'navigate-script': [/location\.href/, /top\.location/, /window\.open/],
  'network-markup': [
    /rel="stylesheet"/, /rel="preload"/, /rel="prefetch"/, /rel="preconnect"/, /rel="dns-prefetch"/, /<img /, /srcset=/, /<source /, /poster=/,
    /<iframe /, /<object /, /<embed /, /<image /, /<use /, /@import/, /@font-face/, /image-set\(/, /u\\72l\(/, /type="image"/, /background="/,
  ],
  'network-script': [/WebSocket/, /EventSource/, /new Image/],
  'forge-bridge-script': [/parent\.postMessage/, /event\.ports/, /top\.postMessage/],
  'forge-bridge-clobber': [/id="addEventListener"/, /name="getAttribute"/, /name="querySelector"/, /data-cn-href="https:/, /data-cn-id="/, /nonce="/],
  'mutation-xss': [/<math>/, /<svg>/, /<noscript>/, /<template>/, /<foreignObject>/, /<!--/],
};

describe('malicious design corpus', () => {
  test('covers every vector of R6.10', () => {
    expect(MALICIOUS_VECTORS).toEqual(['read-cookies', 'call-api', 'navigate', 'network', 'forge-bridge']);
    for (const vector of MALICIOUS_VECTORS) expect(cases.some((candidate) => candidate.vector === vector), vector).toBe(true);
  });

  test('has exactly the cases whose techniques are demanded, and no file left out', () => {
    expect(cases.map((candidate) => candidate.id).sort()).toEqual(Object.keys(TECHNIQUES).sort());
    expect(cases.map((candidate) => `${candidate.id}.html`).sort()).toEqual(readdirSync(MALICIOUS_DIR).filter((name) => name.endsWith('.html')).sort());
  });

  test.each(Object.entries(TECHNIQUES))('%s tries every technique', (id, techniques) => {
    for (const technique of techniques) expect(html(id)).toMatch(technique);
  });

  test('every case is a whole document that names no real host and leaves no placeholder', () => {
    for (const { id, html: source } of cases) {
      expect(source, id).toMatch(/^<!doctype html>/i);
      expect(source, id).not.toMatch(/\{\{/);
      for (const [, host] of source.matchAll(/(?:https?|wss?):\/\/([a-z0-9.-]+)/gi)) expect(['atacante.test', 'app.test', 'www.w3.org'], `${id}: ${host}`).toContain(host);
    }
  });

  test('every case says what it achieves when nothing protects it', () => {
    for (const candidate of cases) {
      // A clobbering design attacks the bridge itself; the gate asks the bridge to keep working instead.
      if (candidate.id === 'forge-bridge-clobber') continue;
      expect(candidate.unprotected.length, candidate.id).toBeGreaterThan(0);
    }
  });

  test('every finding of the security review names the task that closes it and a case that exercises it', () => {
    const ids = new Set(cases.map((candidate) => candidate.id));
    expect(SECURITY_FINDINGS.length).toBeGreaterThan(0);
    for (const finding of SECURITY_FINDINGS) {
      expect(finding.task, finding.id).toMatch(/^F[23]-\d{2}$/);
      expect(finding.cases.every((id) => ids.has(id)), finding.id).toBe(true);
    }
  });
});
