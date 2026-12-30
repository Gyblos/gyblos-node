import { appendFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { currentRequestTimer } from '@gyblos/runtime/request-timing';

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

export async function logChainRead(
  file: string | undefined,
  methods: string,
  delayMs: number,
  signal?: AbortSignal | null,
) {
  const kind = currentRequestTimer() ? 'timed' : 'untimed';
  if (delayMs > 0) await delay(delayMs);
  if (file && !signal?.aborted) appendFileSync(file, `${kind} ${methods}\n`);
}

export const readChainLog = (file: string) =>
  readFile(file, 'utf8').catch(() => '');
