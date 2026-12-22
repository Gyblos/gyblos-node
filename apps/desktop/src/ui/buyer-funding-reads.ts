import type { BuyerFunding } from '../funding/model';

export type BuyerFundingRead<T> = {
  readonly id: number;
  readonly payer?: string;
  readonly offerId?: string;
  readonly funding: Promise<T>;
};

export function createBuyerFundingReads<T>() {
  let generation = 0;
  let newest: BuyerFundingRead<T> | undefined;
  return {
    start(
      payer: string | undefined,
      offerId: string | undefined,
      load: () => Promise<T>,
    ): BuyerFundingRead<T> {
      newest = { id: ++generation, payer, offerId, funding: load() };
      return newest;
    },
    isCurrent(read: BuyerFundingRead<T>) {
      return read.id === generation;
    },
    cancel() {
      generation++;
      newest = undefined;
    },
    newestFor(payer: string | undefined, offerId: string | undefined) {
      if (!newest || newest.payer !== payer || newest.offerId !== offerId)
        return undefined;
      return newest;
    },
  };
}

type SharedBalance = { order: number; funding: BuyerFunding };

export function createSharedBalance() {
  const listeners = new Set<() => void>();
  let started = 0;
  let newest: SharedBalance | null = null;
  return {
    begin: () => ++started,
    publish(order: number, funding: BuyerFunding) {
      if (newest && order <= newest.order) return;
      newest = { order, funding };
      for (const listener of [...listeners]) listener();
    },
    newest: () => newest,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function withSharedBalance(
  own: BuyerFunding | null,
  order: number,
  shared: SharedBalance | null,
) {
  if (
    !own ||
    !shared ||
    shared.order <= order ||
    shared.funding.payer !== own.payer ||
    shared.funding.network !== own.network
  )
    return own;
  const { balanceAtomic, lastBalanceAtomic, lastBalanceAt, solLamports } =
    shared.funding;
  return {
    ...own,
    balanceAtomic,
    ...(lastBalanceAtomic !== undefined && { lastBalanceAtomic }),
    ...(lastBalanceAt !== undefined && { lastBalanceAt }),
    ...(solLamports !== undefined && { solLamports }),
  };
}

export async function readAutoFunding(
  offers: readonly { offerId?: string }[],
  balance: (id: string) => Promise<BuyerFunding | null>,
  current: () => boolean,
) {
  const results: (BuyerFunding | null)[] = [];
  for (const { offerId } of offers) {
    if (!current()) break;
    results.push(offerId ? await balance(offerId).catch(() => null) : null);
  }
  return results;
}
