import type { Exclusions } from './metrics';

export function parseExclusions(_value: unknown): Exclusions {
  throw new Error('not implemented');
}

export function privatePath(
  _value: string | undefined,
  _repoRoot: string,
  _unset: string,
): string {
  throw new Error('not implemented');
}

export function loadExclusions(
  _env: NodeJS.ProcessEnv,
  _repoRoot: string,
  _read: (path: string) => string,
): Exclusions {
  throw new Error('not implemented');
}

export function readPrivateExclusions(_path: string): string {
  throw new Error('not implemented');
}
