/**
 * A deck's speaker notes are for whoever presents: only the PPTX carries them, in its notes pane. No export an
 * audience can open or see has them, whatever the design's own stylesheet says about them.
 */
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { captureAnnotations } from '../../src/export/annotation-capture.js';
import { exportDesignPng } from '../../src/export/export-job.js';
import { exportDesignHandoff } from '../../src/export/handoff.js';
import { exportDesignHtml } from '../../src/export/html.js';
import { exportDesignPdf } from '../../src/export/pdf.js';
import { exportDesignPptx } from '../../src/export/pptx.js';
import { exportDesignReact } from '../../src/export/react.js';
import { exportDesignZip } from '../../src/export/zip.js';
import type { RenderService } from '../../src/render/service.js';
import { pptxSlides } from '../helpers/export.js';

// The design insists on showing its notes: a rule of ours in the stylesheet would lose to this one.
const SHOWN = 'html body section aside.notes{display:block!important}';
const source = `<!doctype html><html><head><style>${SHOWN}</style></head><body><section class="slide" id="a"><h1>Visible</h1><aside class="notes"><p>secreto del orador</p></aside></section></body></html>`;
const files = new Map([['index.html', source]]);
const images = new Map<string, string>();
const SECRET = 'secreto del orador';

/** Keeps every page it is asked to draw. */
function recorder(): { renderer: RenderService; pages: string[] } {
  const pages: string[] = [];
  const keep = (html: string) => void pages.push(html);
  const renderer: RenderService = {
    available: async () => true,
    dom: async ({ html }) => {
      keep(html);
      const nonce = /<script nonce="([^"]+)"/.exec(html)![1]!;
      return `<html><script id="${nonce}" type="application/json">{"slides":[{"boxes":[],"flat":{"dibujo":0,"imagen":0,"control":0,"texto":0}}]}</script></html>`;
    },
    png: async ({ html }) => (keep(html), Buffer.from('png')),
    pdf: async ({ html }) => (keep(html), Buffer.from('pdf')),
    canReadPdf: async () => false,
    canRecord: async () => false,
    video: async () => Buffer.alloc(0),
    pdfText: () => Promise.reject(new Error('unused')),
  };
  return { renderer, pages };
}

const unzipped = (content: Buffer): string => Object.values(unzipSync(content)).map((file) => strFromU8(file)).join('\n');

describe('the speaker notes of a deck', () => {
  test('are not in the HTML, the React component, the ZIP or the hand-off package', async () => {
    const zip = await exportDesignZip(files, images, null, true);
    const handoff = await exportDesignHandoff({ title: 'Deck', revision: 1, section: null, files, images, tokensCss: null, tokens: null, deck: true });

    for (const content of [
      exportDesignHtml(files, images, null, true).content,
      exportDesignReact(files, 'Deck', images, null, true).content,
      unzipped(zip.content),
      unzipped(handoff.content),
    ]) {
      expect(content).toContain('Visible');
      expect(content).not.toContain(SECRET);
    }
  });

  test('are not in any page drawn for a PDF, a picture or an annotated screen', async () => {
    const { renderer, pages } = recorder();
    const design = { title: 'Deck', kind: 'deck' } as const;

    await exportDesignPdf(renderer, { files, images, tokensCss: null, kind: 'deck' });
    await exportDesignPng(renderer, { format: 'png' }, { design, files, images, tokensCss: null });
    await captureAnnotations(renderer, { design, files, images, tokensCss: null }, { designId: '00000000-0000-4000-8000-000000000000', path: 'index.html', width: 800, height: 600, marks: [] });

    expect(pages).toHaveLength(3);
    for (const page of pages) {
      expect(page).toContain('Visible');
      expect(page).not.toContain(SECRET);
    }
  });

  test('travel in the PPTX as notes, and are not in the pictures of its slides', async () => {
    const { renderer, pages } = recorder();

    const { content } = await exportDesignPptx(renderer, { files, images, tokensCss: null, kind: 'deck' }, 'Deck');

    expect(pptxSlides(content)[0]!.notes).toBe(SECRET);
    for (const page of pages) expect(page).not.toContain(SECRET);
  });

  test('an annotated slide is pictured alone, as the board showed it when it was marked', async () => {
    const { renderer, pages } = recorder();
    const two = new Map([['index.html', '<!doctype html><html><head></head><body><section class="slide" id="a">Uno</section><section class="slide" id="b">Dos</section></body></html>']]);

    await captureAnnotations(renderer, { design: { kind: 'deck' }, files: two, images, tokensCss: null }, { designId: '00000000-0000-4000-8000-000000000000', path: 'index.html', slide: 'b', width: 1280, height: 720, marks: [] });

    expect(pages[0]).toContain('body > section.slide:not(#b){display:none!important}');
  });

  test('a design that is not a deck keeps what it wrote', () => {
    expect(exportDesignHtml(files, images, null, false).content).toContain(SECRET);
  });
});
