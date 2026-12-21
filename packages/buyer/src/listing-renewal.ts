import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_DISCOVERY, FREE_BUYER_CODES } from './constants';
import { FreeBuyerError } from './free-chat-error';
import { FreeSelectionFailure } from './free-execution';
import { UnpricedSellerError } from './listing-record';

const unserved = (error: unknown) =>
  error instanceof FreeSelectionFailure ||
  error instanceof UnpricedSellerError ||
  (error instanceof FreeBuyerError &&
    error.code === FREE_BUYER_CODES.UNAVAILABLE);

export function listingRenewal(waitMs: number = BUYER_DISCOVERY.renewalWaitMs) {
  let unlisted = false;
  let refusal: { error: unknown } | undefined;
  const defers = (error: unknown) => !refusal && unlisted && unserved(error);
  const relist = async (error: unknown, signal: AbortSignal) => {
    if (!defers(error)) return false;
    refusal = { error };
    await delay(waitMs, undefined, { signal }).catch(() =>
      signal.throwIfAborted(),
    );
    return true;
  };
  return {
    defers,
    relist,
    reading: () => ({
      unlisted: () => {
        unlisted = true;
      },
      ...(refusal
        ? {
            pageSize: BUYER_DISCOVERY.rereadPageSize,
            timeoutMs: BUYER_DISCOVERY.rereadTimeoutMs,
          }
        : {}),
    }),
    failed(error: unknown): never {
      throw refusal ? refusal.error : error;
    },
    async run<T>(signal: AbortSignal, select: () => Promise<T>) {
      try {
        return await select();
      } catch (error) {
        if (!(await relist(error, signal))) throw error;
        return await select();
      }
    },
  };
}
export type ListingRenewal = ReturnType<typeof listingRenewal>;
