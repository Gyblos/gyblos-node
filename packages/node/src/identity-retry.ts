import { setTimeout as delay } from 'node:timers/promises';

import { unansweredLookup } from '@gyblos/core/identity-policy';
import { IDENTITY_RESOLUTION_LIMITS } from '@gyblos/identity/constants';
import {
  readRegistryIdentity,
  type IdentityResolutionOptions,
  type IdentityResolutionRpc,
} from '@gyblos/identity/resolution';

import { BUYER_IDENTITY } from './constants';

export type IdentityRetries = (waitMs: number) => boolean;

export function identityRetries(): IdentityRetries {
  let since: number | undefined;
  return (waitMs) => {
    const now = performance.now();
    since ??= now;
    return now + waitMs - since <= BUYER_IDENTITY.retryMs;
  };
}

export async function answeredLookup(
  rpc: IdentityResolutionRpc,
  nodeId: string,
  options: Pick<IdentityResolutionOptions, 'registry' | 'signal'>,
  retries: IdentityRetries | undefined,
) {
  const { signal } = options;
  const read = (limitMs: number) =>
    readRegistryIdentity(rpc, nodeId, { ...options, timeoutMs: limitMs });
  const { timeoutMs } = IDENTITY_RESOLUTION_LIMITS;
  const end = performance.now() + timeoutMs;
  let lookup = await read(timeoutMs);
  for (const waitMs of BUYER_IDENTITY.retryWaitsMs) {
    const leftMs = Math.floor(end - performance.now() - waitMs);
    if (!unansweredLookup(lookup) || leftMs < 1 || !retries?.(waitMs)) break;
    await delay(waitMs, undefined, { signal }).catch(() => {});
    if (signal?.aborted) break;
    lookup = await read(leftMs);
  }
  return lookup;
}
