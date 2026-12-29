/** Which screens the reviewer is shown, and what of them reaches the renderer (SDD-165). */
import { describe, expect, test } from 'vitest';
import { screenshotsOf } from '../../../src/design/screens.js';
import type { ScreenRenderer } from '../../../src/render/renderer.js';

const page = (body: string) => `<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body>${body}</body></html>`;
const files = [
  { path: 'b.html', content: page('<p>B</p>') },
  { path: 'styles.css', content: 'p { color: rgb(1, 2, 3) }' },
  { path: 'index.html', content: page('<script>alert(1)</script><img src="https://example.com/x.png" alt=""><p onclick="x()">A</p>') },
  { path: 'c.html', content: page('<p>C</p>') },
  { path: 'd.html', content: page('<p>D</p>') },
];

const recording = (picture: Buffer | null = Buffer.from('png')) => {
  const drawn: { html: string; width: number }[] = [];
  const renderer: ScreenRenderer = {
    screenshot: async (html, { width }) => {
      drawn.push({ html, width });
      return picture;
    },
  };
  return { renderer, drawn };
};

describe('the screens shown to the reviewer', () => {
  test('are sanitized, index first, at most three, with their styles embedded', async () => {
    const { renderer, drawn } = recording();

    const shots = await screenshotsOf(files, 'web_prototype', renderer);

    expect(shots.map((shot) => shot.path)).toEqual(['index.html', 'b.html', 'c.html']);
    expect(shots[0]).toMatchObject({ width: 1280, image: { mediaType: 'image/png', base64: Buffer.from('png').toString('base64') } });
    expect(drawn[0]!.html).not.toMatch(/<script|onclick|example\.com/);
    expect(drawn[0]!.html).toContain('rgb(1, 2, 3)');
  });

  test('a mobile design is drawn at a phone width', async () => {
    const { renderer, drawn } = recording();

    await screenshotsOf(files, 'mobile_app', renderer);

    expect(drawn[0]!.width).toBe(390);
  });

  test('a screen that cannot be drawn is left out', async () => {
    await expect(screenshotsOf(files, 'web_prototype', recording(null).renderer)).resolves.toEqual([]);
  });
});
