/**
 * WO-1091 (SDD-156, PRD-046 R16.3): image, voice, music and video are disabled with the reason of the media
 * port, and the agent is offered no tool that would generate them.
 */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { createDisabledMediaProvider, MEDIA_DISABLED_REASON, MEDIA_FEATURES } from '../../src/agent/media-provider.js';
import { DESIGN_FILE_TOOLS } from '../../src/agent/tools/design-files.js';
import { ALL_AGENT_TOOLS } from '../../src/agent/tools/index.js';
import { says, useConstruirServer } from '../helpers/construir.js';

const MEDIA_TOOL = /image|imagen|audio|voice|speech|voz|music|video|media/i;

describe('disabled media capabilities (WO-1091)', () => {
  const server = useConstruirServer();

  const mediaUrl = (org: string, project: string) => `/api/app/organizations/${org}/projects/${project}/media`;

  test('the port lists image, voice, music and video as disabled, each with its reason', () => {
    expect(MEDIA_FEATURES).toEqual(['image', 'voice', 'music', 'video']);
    expect(createDisabledMediaProvider().capabilities()).toEqual(MEDIA_FEATURES.map((feature) => ({ feature, available: false, reason: MEDIA_DISABLED_REASON })));
  });

  test('the API answers the same to anyone who can see the project', async () => {
    const { user, get, org, project } = await server.setup(createFakeLlmClient([]));
    const viewer = await user({ project: 'viewer' });

    const res = await get(mediaUrl(org.slug, project.slug), viewer.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ capabilities: createDisabledMediaProvider().capabilities() });
  });

  test('it is not answered without a session nor to someone outside the project', async () => {
    const { app, user, get, org, project } = await server.setup(createFakeLlmClient([]));
    const outsider = await user({ other: 'editor' });

    expect((await app.inject({ method: 'GET', url: mediaUrl(org.slug, project.slug), headers: { host: new URL(server.publicUrl).host } })).statusCode).toBe(401);
    expect((await get(mediaUrl(org.slug, project.slug), outsider.cookie)).statusCode).toBe(404);
  });

  test('no tool the agent can be given generates media', async () => {
    const llmClient = createFakeLlmClient([says('No puedo generar imágenes.')]);
    const { createConversation, send } = await server.setup(llmClient);

    await send(await createConversation(), 'generame un video');

    const offered = llmClient.calls[0]!.tools!.map((tool) => tool.name);
    expect(offered.length).toBeGreaterThan(5);
    expect([...offered, ...ALL_AGENT_TOOLS.map((tool) => tool.name), ...DESIGN_FILE_TOOLS.map((tool) => tool.name)].filter((name) => MEDIA_TOOL.test(name))).toEqual([]);
  });
});
