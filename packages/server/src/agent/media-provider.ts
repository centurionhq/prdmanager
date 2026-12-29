/**
 * `MediaProvider` port (ADR-012 D14, PRD-046 R16.3): image, audio and video generation. There is no provider
 * for any of them yet, so the only implementation is the disabled one, which answers with the reason.
 */
export type MediaKind = 'image' | 'audio' | 'video';

export interface MediaRequest {
  kind: MediaKind;
  prompt: string;
}

export interface MediaResult {
  status: 'disabled';
  /** Shown to the person as is. */
  reason: string;
}

/** What a person would ask for; voice and music are both `audio` to the provider. */
export const MEDIA_FEATURES = ['image', 'voice', 'music', 'video'] as const;

export interface MediaCapability {
  feature: (typeof MEDIA_FEATURES)[number];
  available: false;
  /** Shown to the person as is. */
  reason: string;
}

export interface MediaProvider {
  generate(request: MediaRequest): Promise<MediaResult>;
  capabilities(): MediaCapability[];
}

export const MEDIA_DISABLED_REASON = 'no hay un proveedor configurado para generar imágenes, audio o video';

export function createDisabledMediaProvider(): MediaProvider {
  return {
    generate: () => Promise.resolve({ status: 'disabled', reason: MEDIA_DISABLED_REASON }),
    capabilities: () => MEDIA_FEATURES.map((feature) => ({ feature, available: false, reason: MEDIA_DISABLED_REASON })),
  };
}
