/** The renderer's refusals (SDD-155, WO-1061): without every piece of the isolation nothing is ever started. */
import { describe, expect, test, vi } from 'vitest';
import { createRenderService, RenderError, sandboxCommand } from '../../src/render/service.js';

const BROWSER = '/opt/browsers/chrome-headless-shell-linux64/chrome-headless-shell';
const png = { html: '<p>x</p>', width: 100, height: 100 };

function service(over: Parameters<typeof createRenderService>[0] = {}) {
  const run = vi.fn(async () => ({ code: 1, timedOut: false }));
  return { run, renderer: createRenderService({ browserPath: BROWSER, exists: () => true, run, ...over }) };
}

describe('render service (WO-1061)', () => {
  test.each(['/usr/bin/bwrap', '/usr/bin/systemd-run', '/usr/bin/prlimit', BROWSER])('without %s nothing is started', async (missing) => {
    const { run, renderer } = service({ exists: (path) => path !== missing });

    expect(await renderer.available()).toBe(false);
    await expect(renderer.png(png)).rejects.toMatchObject({ code: 'isolation_unavailable' });
    expect(run).not.toHaveBeenCalled();
  });

  test('switched off, nothing is started', async () => {
    const { run, renderer } = service({ enabled: false });

    await expect(renderer.png(png)).rejects.toBeInstanceOf(RenderError);
    expect(run).not.toHaveBeenCalled();
  });

  test('a sandbox that cannot be set up leaves it unavailable, and the browser is never run outside it', async () => {
    const { run, renderer } = service();

    expect(await renderer.available()).toBe(false);
    await expect(renderer.png(png)).rejects.toMatchObject({ code: 'isolation_unavailable' });
    for (const [command] of run.mock.calls as unknown as [string[]][]) {
      expect(command[0]).toBe('/usr/bin/systemd-run');
      expect(command).toContain('--unshare-all');
    }
  });

  test('the command caps memory and tasks, unshares everything and binds only what it needs', () => {
    const command = sandboxCommand({ browserPath: BROWSER, inDir: '/w/in', outDir: '/w/out', memoryMb: 512, command: [BROWSER, '--headless'] });
    const line = command.join(' ');

    expect(line).toContain('-p MemoryMax=512M -p MemorySwapMax=0 -p TasksMax=');
    expect(line).toContain('--unshare-all --die-with-parent --new-session');
    expect(line).toContain('--ro-bind /w/in /in');
    expect(line).toContain('--bind /w/out /out');
    expect(line).toContain('--clearenv');
    expect(line).not.toContain('--share-net');
    expect(command).not.toContain('/home');
    expect(command.slice(-2)).toEqual([BROWSER, '--headless']);
  });

  test.each([
    { width: 0, height: 10 },
    { width: 10, height: 100_000 },
    { width: 1.5, height: 10 },
  ])('refuses the size %o', async (size) => {
    const { renderer } = service();

    await expect(renderer.png({ html: 'x', ...size })).rejects.toMatchObject({ code: 'invalid_request' });
  });
});
