/**
 * WO-1093 (SDD-156, PRD-046 R6.13, R16.3): no key or provider of media is configured, nothing of media goes
 * out, and the model's key stays between the environment and its client. A guard over the sources: adding a
 * media provider or reading the key somewhere else has to change this on purpose.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, test } from 'vitest';
import { createDisabledMediaProvider } from '../../src/agent/media-provider.js';

const PACKAGES = join(import.meta.dirname, '..', '..', '..');
const ROOT = join(PACKAGES, '..');

const sources = readdirSync(PACKAGES, { withFileTypes: true }).flatMap((entry) => {
  try {
    return (readdirSync(join(PACKAGES, entry.name, 'src'), { recursive: true }) as string[])
      .filter((path) => /\.tsx?$/.test(path))
      .map((path) => join(PACKAGES, entry.name, 'src', path));
  } catch {
    return [];
  }
});
const read = (path: string) => readFileSync(path, 'utf8');
const named = (pattern: RegExp) => sources.filter((path) => pattern.test(read(path))).map((path) => relative(PACKAGES, path)).sort();

const MEDIA_KEY = /\b(PRDM_)?(OPENAI|ELEVENLABS|REPLICATE|STABILITY|RUNWAY|SUNO|MIDJOURNEY|FAL|IMAGE|VOICE|SPEECH|AUDIO|MUSIC|VIDEO|MEDIA)\w*_(API_KEY|KEY|TOKEN|SECRET|BASE_URL)\b/;
const MEDIA_HOST = /api\.(openai|elevenlabs|replicate|stability|runwayml|suno)\.|generativelanguage\.googleapis|fal\.run/i;

describe('media and model key guard (WO-1093)', () => {
  test('the sources were found', () => {
    expect(sources.length).toBeGreaterThan(200);
  });

  test('no setting holds a media key or provider address', () => {
    expect(named(MEDIA_KEY)).toEqual([]);
    expect(named(MEDIA_HOST)).toEqual([]);
    expect(read(join(ROOT, '.env.example'))).not.toMatch(MEDIA_KEY);
  });

  test('the media port is the disabled one and cannot reach the network', async () => {
    expect(await createDisabledMediaProvider().generate({ kind: 'image', prompt: 'x' })).toMatchObject({ status: 'disabled' });
    expect(read(join(PACKAGES, 'server/src/agent/media-provider.ts'))).not.toMatch(/\bfetch\(|node:(https?|net)|net\/egress|\bimport\b/);
  });

  test('the model key is read only where the client is made, so no design, prompt or screen can carry it', () => {
    expect(named(/\bapiKey\b|DEEPSEEK_API_KEY/)).toEqual(['server/src/agent/deepseek-client.ts', 'server/src/env.ts', 'server/src/logging.ts', 'server/src/main.ts']);
    // In main it only goes to the client; logging only names it to hide it.
    expect(read(join(PACKAGES, 'server/src/main.ts')).split('\n').filter((line) => line.includes('apiKey') && !/env\.deepseek\.apiKey/.test(line))).toEqual([]);
  });
});
