/** Text of a PDF, taken out inside the sandbox (SDD-155, WO-1077). Skipped where the machine cannot isolate. */
import { describe, expect, test, vi } from 'vitest';
import { createRenderService } from '../../src/render/service.js';
import { pdfWith } from '../helpers/pdf.js';

const renderer = createRenderService();
const canExtract = await renderer.canReadPdf();

test('without the sandbox or the extractor nothing is run', async () => {
  const run = vi.fn();
  const none = createRenderService({ exists: (path) => path !== '/usr/bin/pdftotext', run });

  expect(await none.canReadPdf()).toBe(false);
  await expect(none.pdfText(pdfWith('x'))).rejects.toMatchObject({ code: 'isolation_unavailable' });
  expect(run).not.toHaveBeenCalled();
});

describe.skipIf(!canExtract)('pdf text (WO-1077)', () => {
  test('gives the text of the document', async () => {
    expect(await renderer.pdfText(pdfWith('Requisitos de alta'))).toEqual({ text: expect.stringContaining('Requisitos de alta'), truncated: false });
  }, 30_000);

  test('cuts long text at the cap', async () => {
    const short = createRenderService({ maxPdfChars: 5 });

    expect(await short.pdfText(pdfWith('abcdefghij'))).toEqual({ text: 'abcde', truncated: true });
  }, 30_000);

  test('a document with no text is empty, not an error', async () => {
    expect((await renderer.pdfText(pdfWith(''))).text.trim()).toBe('');
  }, 30_000);

  test.each([
    ['garbage', Buffer.from('%PDF-1.4\nnot a pdf at all')],
    ['a huge page count that is not there', Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Pages /Count 999999999 /Kids [1 0 R] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF')],
  ])('%s fails without taking the server with it', async (_name, pdf) => {
    const result = await renderer.pdfText(pdf).then(
      ({ text }) => text.trim(),
      (error: { code: string }) => error.code,
    );

    expect(['', 'failed', 'timeout']).toContain(result);
    expect(await renderer.canReadPdf()).toBe(true);
  }, 60_000);
});
