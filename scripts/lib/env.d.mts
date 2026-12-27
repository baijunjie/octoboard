export function readEnvFile(name: string): Record<string, string | undefined>;
export function loadEnv(...names: string[]): void;
export function localValue(name: string, root?: string): string | undefined;
