export declare const COMMON_NAMES: Record<string, string>;
export declare const IMPORTED: Record<string, Record<string, string>>;
export declare function renderImportedTokens(id: string, upstreamTokens: string, adjustments: Record<string, string>): string;
export declare function renderImportedSystem(id: string): Promise<Record<string, string>>;
