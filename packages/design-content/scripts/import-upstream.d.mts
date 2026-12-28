export declare const MAX_FILE_BYTES: number;

export interface UpstreamManifest {
  repository: string;
  commit: string;
  license: { path: string; sha256: string };
  files: { path: string; sha256: string }[];
}

export declare function importUpstream(options: { cloneDir: string; packageDir?: string }): Promise<UpstreamManifest>;
