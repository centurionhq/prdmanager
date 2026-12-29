/**
 * Editing a design by hand (SDD-142) and what goes with the floating bar (SDD-163): locks and comments on an
 * element. Every write is made against the version of the screen it was read at.
 */
import { z } from 'zod';
import { designLockSchema, designTweakResultSchema, type DesignTweakRequest, type DesignTweakResult, type DesignEditRequest, type DesignLock, type DesignLockTarget } from '@prdm/contracts';
import { ApiClientError } from './api-client-error.js';
import { designApiPath } from './design.js';
import { parseResponse } from './parse-response.js';
import { request } from './request.js';

const writtenSchema = z.object({ file: z.object({ version: z.number().int().positive() }), revision: z.number().int().nonnegative() });

export async function editDesign(orgSlug: string, projectSlug: string, designId: string, input: DesignEditRequest): Promise<z.infer<typeof writtenSchema>> {
  return parseResponse(writtenSchema, await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/edit`, { method: 'POST', body: input }));
}

export async function tweakDesign(orgSlug: string, projectSlug: string, designId: string, input: DesignTweakRequest): Promise<DesignTweakResult> {
  return parseResponse(designTweakResultSchema, await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/tweaks`, { method: 'POST', body: input }));
}

export async function listDesignLocks(orgSlug: string, projectSlug: string, designId: string): Promise<DesignLock[]> {
  return parseResponse(z.object({ locks: z.array(designLockSchema) }), await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/locks`)).locks;
}

export async function lockDesignElement(orgSlug: string, projectSlug: string, designId: string, target: DesignLockTarget): Promise<DesignLock> {
  const body = await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/locks`, { method: 'POST', body: target });
  return parseResponse(z.object({ lock: designLockSchema }), body).lock;
}

export async function unlockDesignElement(orgSlug: string, projectSlug: string, designId: string, { path, elementId }: DesignLockTarget): Promise<void> {
  // Answers `204`, which `request` reads as a body that is missing.
  await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/locks?${new URLSearchParams({ path, elementId }).toString()}`, { method: 'DELETE' }).catch((error: unknown) => {
    if (!(error instanceof ApiClientError && error.status === 204)) throw error;
  });
}

export async function commentOnElement(orgSlug: string, projectSlug: string, designId: string, { path, elementId, body }: DesignLockTarget & { body: string }): Promise<void> {
  await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/comments`, { method: 'POST', body: { path, anchor: { type: 'element', elementId }, body } });
}
