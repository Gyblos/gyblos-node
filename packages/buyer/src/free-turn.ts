import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-paid-error';
import {
  FREE_EXECUTION_CODES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { FREE_BUYER } from './constants';
import { conversationTooLong } from './free-chat-error';
import { tooLongForFree } from './input-size';

export class TakenPlace extends UnsentSellerBusyError {
  constructor(
    nodeId: string,
    readonly answer: FreeClientError,
  ) {
    super(nodeId, true);
  }
}

export function refuseTooLong(input: Parameters<typeof tooLongForFree>[0]) {
  if (tooLongForFree(input)) throw conversationTooLong();
}
export const withReasoning = ({ offer }: SignedOfferV2) =>
  offer.reasoning !== REASONING_LEVELS.OFF;
export const unreachedSeller = (nodeId: string): never => {
  throw new UnsentSellerBusyError(nodeId, true, true);
};
const NOT_SENT: ReadonlySet<string> = new Set([
  FREE_EXECUTION_CODES.INTERNAL,
  FREE_EXECUTION_CODES.TIMEOUT,
  FREE_EXECUTION_CODES.EXPIRED,
]);
export class Unreached {
  readonly reached = false;
}
export type NotTaken = TakenPlace | Unreached;
export const notTaken = (result: unknown): result is NotTaken =>
  result instanceof TakenPlace || result instanceof Unreached;
export const unsentOutcome = ({ remote, code }: FreeClientError) =>
  !remote && NOT_SENT.has(code) ? new Unreached() : undefined;

export function placeTaken(error: unknown): error is FreeClientError {
  return (
    error instanceof FreeClientError &&
    error.remote &&
    !error.consumerFailure &&
    error.code === FREE_EXECUTION_CODES.BUSY
  );
}

export class Resent {
  constructor(
    readonly error: FreeClientError,
    readonly refusal?: { askAgain?: string },
  ) {}
}

export function lostPlaces() {
  const asked = new Set<string>();
  const lost = new Set<string>();
  const returning = new Set<string>();
  let times = 0;
  let misses = 0;
  let resends = 0;
  let answer: FreeClientError | undefined;
  const add = (taken: TakenPlace, wait?: { mark(nodeId: string): void }) => {
    wait?.mark(taken.nodeId);
    answer = taken.answer;
    asked.add(taken.nodeId);
    if (
      ++times > BUYER_ROUTING_DEFAULTS.maxLostPlaces ||
      asked.size + resends > FREE_BUYER.maxResends
    )
      throw answer;
    returning.delete(taken.nodeId);
    lost.add(taken.nodeId);
  };
  const miss = (
    nodeId: string,
    wait?: { mark(nodeId: string, unreached: boolean): void },
  ) => {
    returning.delete(nodeId);
    if (++misses > BUYER_ROUTING_DEFAULTS.maxLostPlaces) return false;
    wait?.mark(nodeId, true);
    lost.add(nodeId);
    return true;
  };
  return {
    answer: () => answer,
    add,
    miss,
    lose: (
      result: NotTaken,
      nodeId: string,
      wait?: { mark(nodeId: string, unreached?: boolean): void },
    ) =>
      result instanceof TakenPlace ? add(result, wait) : miss(nodeId, wait),
    mayResend: () => asked.size + resends < FREE_BUYER.maxResends,
    resent(nodeId?: string) {
      resends++;
      if (nodeId) returning.add(nodeId);
    },
    async counted<T>(run: () => Promise<T>) {
      try {
        return await run();
      } catch (error) {
        if (error instanceof TakenPlace) add(error);
        else if (error instanceof UnsentSellerBusyError && !miss(error.nodeId))
          return undefined;
        throw error;
      }
    },
    askAgain() {
      for (const nodeId of lost) returning.add(nodeId);
      lost.clear();
    },
    takeReturn: (nodeId: string) => returning.delete(nodeId),
    excluding: (excluded: ReadonlySet<string>) =>
      new Set([...excluded].filter((nodeId) => !returning.has(nodeId))),
  };
}
