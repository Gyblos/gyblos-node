import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-paid-error';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { FREE_BUYER } from './constants';

export class TakenPlace extends UnsentSellerBusyError {
  constructor(
    nodeId: string,
    readonly answer: FreeClientError,
  ) {
    super(nodeId, true);
  }
}

export function placeTaken(error: unknown): error is FreeClientError {
  return (
    error instanceof FreeClientError &&
    error.remote &&
    !error.consumerFailure &&
    error.code === FREE_EXECUTION_CODES.BUSY
  );
}

export function lostPlaces() {
  const asked = new Set<string>();
  const lost = new Set<string>();
  const returning = new Set<string>();
  let times = 0;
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
  return {
    answer: () => answer,
    add,
    mayResend: () => asked.size + resends < FREE_BUYER.maxResends,
    resent: () => void resends++,
    async counted<T>(run: () => Promise<T>) {
      try {
        return await run();
      } catch (error) {
        if (error instanceof TakenPlace) add(error);
        throw error;
      }
    },
    askAgain() {
      for (const nodeId of lost) returning.add(nodeId);
      lost.clear();
    },
    returns: (nodeId: string) => returning.has(nodeId),
    excluding: (excluded: ReadonlySet<string>) =>
      new Set([...excluded].filter((nodeId) => !returning.has(nodeId))),
  };
}
