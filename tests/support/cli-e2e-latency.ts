import { readFile } from 'node:fs/promises';

import { CLI_E2E_WRITE_METHODS } from './cli-e2e-constants';

export function chainReadBody(body: BodyInit | null | undefined) {
  if (typeof body !== 'string') return false;
  try {
    const parsed: unknown = JSON.parse(body);
    const calls = Array.isArray(parsed) ? parsed : [parsed];
    return (
      calls.length > 0 &&
      calls.every(
        (call) =>
          typeof call === 'object' &&
          call !== null &&
          'jsonrpc' in call &&
          call.jsonrpc === '2.0' &&
          'method' in call &&
          typeof call.method === 'string' &&
          !CLI_E2E_WRITE_METHODS.includes(call.method),
      )
    );
  } catch {
    return false;
  }
}

export const readLines = (file: string) =>
  readFile(file, 'utf8').then(
    (text) => text.split('\n').filter((line) => line !== '').length,
    () => 0,
  );
