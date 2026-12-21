export interface D1Source {
  app: string;
  database: string;
  env?: string;
  config?: string;
}

export type D1Target =
  { kind: 'remote' } | { kind: 'local'; persistTo: string };

export type WranglerRun = (
  file: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => string;

export function assertReadOnlySql(_sql: string): string {
  throw new Error('not implemented');
}

export function parseD1Rows(_text: string): Record<string, unknown>[] {
  throw new Error('not implemented');
}

export function d1Rows(
  _source: D1Source,
  _sql: string,
  _target: D1Target,
  _run: WranglerRun | undefined,
  _repoRoot: string,
): Record<string, unknown>[] {
  throw new Error('not implemented');
}
