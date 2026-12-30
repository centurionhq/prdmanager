export declare function parseByteValue(text: string, label: string): number;
export declare function parseMemoryStat(text: string): { inactiveFile: number };
export declare function containerBytes(files: { current: string; stat: string; swap: string }): number;
export declare function parseSmapsRollup(text: string): number;
