import { setTimeout as delay } from 'node:timers/promises';

import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-paid-error';
import type { QuestionBound } from '@gyblos/node/buyer-routing';

import { busyWait, type WaitNotices } from './busy-wait';
import { BUYER_DISCOVERY, FREE_BUYER_CODES } from './constants';
import { FreeBuyerError } from './free-chat-error';
import { FreeSelectionFailure } from './free-execution';
import { UnpricedSellerError } from './listing-record';
import type { MissedSeller } from './long-refusals';
import { ENGINE_FAILURE_PAUSES_MS } from './requote-constants';
import { questionRests } from './resting-sellers';

const unchosen = (error: unknown) => error instanceof FreeSelectionFailure;
const refused = (error: unknown) =>
  unchosen(error) ||
  error instanceof UnpricedSellerError ||
  (error instanceof FreeBuyerError &&
    error.code === FREE_BUYER_CODES.UNAVAILABLE);
const unserved = (error: unknown) =>
  refused(error) || (error instanceof Error && refused(error.cause));

const REREAD = {
  pageSize: BUYER_DISCOVERY.rereadPageSize,
  timeoutMs: BUYER_DISCOVERY.rereadTimeoutMs,
};

export function listingRenewal(
  waitMs: number = BUYER_DISCOVERY.renewalWaitMs,
  wait = busyWait(),
  told: WaitNotices = {},
) {
  const askedAt = performance.now();
  const rest = questionRests(askedAt);
  let unlisted = false;
  let waited = false;
  let looked = false;
  let refusal: { error: unknown } | undefined;
  let broken = false;
  let engineFailures = 0;
  const awaits = (error: unknown) => !waited && unlisted && unserved(error);
  const relist = async (error: unknown, signal: AbortSignal) => {
    if (!awaits(error)) return false;
    waited = true;
    refusal = { error };
    await delay(waitMs, undefined, { signal }).catch(() =>
      signal.throwIfAborted(),
    );
    return true;
  };
  const turn = async (error: unknown, signal: AbortSignal, notices = told) => {
    if (await relist(error, signal)) return true;
    if (error instanceof UnsentSellerBusyError)
      wait.mark(error.nodeId, error.unreached);
    else if (!unchosen(error)) return false;
    if (await wait.turn(error, signal, notices)) return true;
    return unchosen(error) && rest.again();
  };
  const engineRest = async (nodeId: string, signal: AbortSignal) => {
    const pauseMs = ENGINE_FAILURE_PAUSES_MS[engineFailures];
    if (pauseMs === undefined || !wait.leaves(pauseMs)) return false;
    engineFailures++;
    told.rest?.(new Set([nodeId]));
    await wait.rested(pauseMs, signal);
    return true;
  };
  const failed = (error: unknown): never => {
    const busy = wait.refusal();
    if (busy) throw busy.error;
    broken = refusal !== undefined;
    throw refusal ? refusal.error : error;
  };
  return {
    defers: (error: unknown) =>
      awaits(error) || (unchosen(error) && (wait.open() || rest.found())),
    relist,
    turn,
    engineRest,
    wait,
    rest,
    reading: () => {
      if (broken) throw refusal?.error;
      return {
        askedAt,
        page: wait.page,
        unlisted: () => {
          unlisted = true;
        },
        lookAgain: () => {
          const first = !looked;
          looked = true;
          return first;
        },
        ...(waited ? REREAD : {}),
      };
    },
    failed,
    served() {
      rest.served();
      refusal = undefined;
      broken = false;
    },
    async serve<T>(signal: AbortSignal, select: () => Promise<T>) {
      for (;;)
        try {
          return await select();
        } catch (error) {
          if (!(await turn(error, signal))) throw error;
        }
    },
    run: <T>(signal: AbortSignal, select: () => Promise<T>) =>
      select().catch(async (error: unknown) => {
        if (!(await relist(error, signal))) throw error;
        return select();
      }),
  };
}
export type ListingRenewal = ReturnType<typeof listingRenewal>;

export function busyRefusals(
  { turn, wait }: Pick<ListingRenewal, 'turn' | 'wait'>,
  { openAtomic }: Pick<QuestionBound, 'openAtomic'> = {},
) {
  let missed: MissedSeller | undefined;
  return {
    sawBusy: wait.saw,
    isBusy: (nodeId: string) => wait.busyNow().has(nodeId),
    markBusy: wait.mark,
    openAtomic,
    missedFree: () => missed,
    async busyTurn(error: unknown, signal: AbortSignal, waiting: boolean) {
      const failure = error instanceof FreeSelectionFailure ? error : undefined;
      const limited =
        failure?.decision.code === SELLER_SELECTION_CODES.RATE_LIMITED;
      if (
        (waiting || limited || wait.busyNow().size > 0) &&
        (await turn(error, signal))
      )
        return true;
      const away = failure?.retryAt !== undefined || wait.awayNow();
      missed = { error, away };
      return false;
    },
  };
}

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
    return renewal ? renewal.serve(signal, attempt) : attempt();
  };
}
