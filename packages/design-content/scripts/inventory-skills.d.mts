export declare const WITHDRAWN: string[];
export declare const ADAPTED: Record<string, string[]>;
export declare function inventorySkills(options: { cloneDir: string; packageDir?: string }): Promise<{
  commit: string;
  skills: { upstream: string; sha256: string; status: string; reason: string | null; skill: string | null }[];
}>;
