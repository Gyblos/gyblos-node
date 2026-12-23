import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_DISCOVERY, FREE_BUYER_CODES } from './constants';
import { FreeBuyerError } from './free-chat-error';
import { FreeSelectionFailure } from './free-execution';
import { UnpricedSellerError } from './listing-record';

const refused = (error: unknown) =>
  error instanceof FreeSelectionFailure ||
  error instanceof UnpricedSellerError ||
  (error instanceof FreeBuyerError &&
    error.code === FREE_BUYER_CODES.UNAVAILABLE);
const unserved = (error: unknown) =>
  refused(error) || (error instanceof Error && refused(error.cause));

export function listingRenewal(waitMs: number = BUYER_DISCOVERY.renewalWaitMs) {
  let unlisted = false;
  let waited = false;
  let looked = false;
  let refusal: { error: unknown } | undefined;
  let broken = false;
  const defers = (error: unknown) => !waited && unlisted && unserved(error);
  const relist = async (error: unknown, signal: AbortSignal) => {
    if (!defers(error)) return false;
    waited = true;
    refusal = { error };
    await delay(waitMs, undefined, { signal }).catch(() =>
      signal.throwIfAborted(),
    );
    return true;
  };
  const failed = (error: unknown): never => {
    broken = refusal !== undefined;
    throw refusal ? refusal.error : error;
  };
  return {
    defers,
    relist,
    reading: () => {
      if (broken) throw refusal?.error;
      return {
        unlisted: () => {
          unlisted = true;
        },
        lookAgain: () => {
          const first = !looked;
          looked = true;
          return first;
        },
        ...(waited
          ? {
              pageSize: BUYER_DISCOVERY.rereadPageSize,
              timeoutMs: BUYER_DISCOVERY.rereadTimeoutMs,
            }
          : {}),
      };
    },
    failed,
    served() {
      refusal = undefined;
      broken = false;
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

export function relisting<Route, Winner>(
  renewal: ListingRenewal | undefined,
  select: (
    excluded: ReadonlySet<string>,
    signal: AbortSignal,
    route: Route,
  ) => Promise<Winner>,
): typeof select {
  return (excluded, signal, route) => {
    renewal?.served();
    const attempt = () => select(excluded, signal, route);
    return renewal ? renewal.run(signal, attempt) : attempt();
  };
}
