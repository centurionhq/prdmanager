/** WO-1097 (SDD-156, PRD-046 R17): an animated screen comes out as a WebM, only ever drawn in isolation. */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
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

  it('keeps no picture waiting while it records', async () => {
    let finish!: () => void;
    const recording = new Promise<void>((resolve) => (finish = resolve));
    let started!: () => void;
    const onScreen = new Promise<void>((resolve) => (started = resolve));
    const run: RunSandbox = async (command) => {
      const out = command[command.indexOf('/out') - 1]!;
      if (command.includes('/in/driver.cjs')) {
        started();
        await recording;
        await writeFile(join(out, 'video.webm'), Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
      } else await writeFile(join(out, 'screen.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      return { code: 0, timedOut: false };
    };
    const drawn = createRenderService({ run, browserPath: '/x/shell', ffmpegPath: '/y/ffmpeg', exists: () => true });
    let recorded = false;
    const video = drawn.video({ html: ANIMATED }).then(() => (recorded = true));
    await onScreen;

    await drawn.png({ html: ANIMATED, width: 64, height: 64 });

    expect(recorded).toBe(false);
    finish();
    await video;
  });
});
