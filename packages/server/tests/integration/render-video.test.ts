/** WO-1097 (SDD-156, PRD-046 R17): an animated screen comes out as a WebM, only ever drawn in isolation. */
import { describe, expect, it } from 'vitest';
import { createRenderService, RenderError, type RunSandbox } from '../../src/render/service.js';

const renderer = createRenderService();
const page = (css: string) => `<!DOCTYPE html><html><head><style>${css}</style></head><body><div id="b">x</div></body></html>`;
const ANIMATED = page('@keyframes go { to { transform: translateX(400px) } } #b { width: 80px; height: 80px; background: #c00; animation: go 0.4s linear }');

describe('recording an animated screen', () => {
  it('records it as WebM, says when nothing moves and refuses one over 30 s', async ({ skip }) => {
    if (!(await renderer.canRecord())) skip();

    const video = await renderer.video({ html: ANIMATED });
    expect(video.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
    expect(video.length).toBeGreaterThan(500);
    await expect(renderer.video({ html: page('') })).rejects.toMatchObject({ code: 'no_animation' });
    await expect(renderer.video({ html: page('@keyframes go { to { opacity: 0 } } #b { animation: go 45s }') })).rejects.toMatchObject({ code: 'too_long' });
  }, 120_000);

  it('records nothing without isolation or without the encoder', async () => {
    const run: RunSandbox = () => Promise.reject(new Error('never'));
    for (const over of [{ enabled: false }, { ffmpegPath: '/nowhere/ffmpeg' }]) {
      const off = createRenderService({ run, ...over });
      await expect(off.canRecord()).resolves.toBe(false);
      await expect(off.video({ html: ANIMATED })).rejects.toBeInstanceOf(RenderError);
    }
  });
});
