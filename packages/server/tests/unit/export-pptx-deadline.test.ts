/** A PPTX is many drawings on the one export lane: together they have a deadline (SDD-155; WO-1068). */
import { describe, expect, test } from 'vitest';
import { exportDesignPptx } from '../../src/export/pptx.js';
import { RenderError, type RenderService } from '../../src/render/service.js';

const files = new Map([['index.html', '<!doctype html><html><head></head><body><section class="slide" id="a">Uno</section></body></html>']]);
const design = { files, images: new Map<string, string>(), tokensCss: null, kind: 'deck' as const };

/** Reads the layout at once and then never finishes a picture, until it is told to stop. */
const stuck: RenderService = {
  available: async () => true,
  dom: async ({ html }) => {
    const nonce = /<script nonce="([^"]+)"/.exec(html)![1]!;
    return `<html><script id="${nonce}" type="application/json">{"slides":[{"boxes":[],"flat":{}}]}</script></html>`;
  },
  png: (_request, signal) => new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new RenderError('cancelled')), { once: true })),
  pdf: () => Promise.reject(new Error('unused')),
  canReadPdf: async () => false,
  canRecord: async () => false,
  video: async () => Buffer.alloc(0),
  pdfText: () => Promise.reject(new Error('unused')),
};

describe('the deadline of a PPTX export', () => {
  test('a deck that takes too long is given up, and said so', async () => {
    await expect(exportDesignPptx(stuck, design, 'Deck', undefined, { deadlineMs: 50 })).rejects.toMatchObject({ name: 'ExportError', code: 'export_too_slow' });
  }, 5_000);

  test('a cancelled export stays cancelled', async () => {
    const cancel = new AbortController();
    setTimeout(() => cancel.abort(), 10);

    await expect(exportDesignPptx(stuck, design, 'Deck', cancel.signal, { deadlineMs: 60_000 })).rejects.toMatchObject({ code: 'cancelled' });
  }, 5_000);
});
