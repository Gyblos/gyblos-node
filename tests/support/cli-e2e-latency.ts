import { readFile } from 'node:fs/promises';

import { CLI_E2E_WRITE_METHODS } from './cli-e2e-constants';

export function chainReadMethods(
  body: BodyInit | null | undefined,
): string | undefined {
  if (typeof body !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(body);
    const calls = Array.isArray(parsed) ? parsed : [parsed];
    const methods = calls.map((call) =>
      typeof call === 'object' &&
      call !== null &&
      'jsonrpc' in call &&
      call.jsonrpc === '2.0' &&
      'method' in call &&
      typeof call.method === 'string'
        ? call.method
        : undefined,
    );
    if (
      methods.length === 0 ||
      methods.some(
        (method) =>
          method === undefined || CLI_E2E_WRITE_METHODS.includes(method),
      )
    )
      return undefined;
    return methods.join(',');
  } catch {
    return undefined;
  }
}

export const readChainLog = (file: string) =>
  readFile(file, 'utf8').catch(() => '');
