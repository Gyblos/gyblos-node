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

type SharedBalance = { order: number; since: number; funding: BuyerFunding };

export function createSharedBalance() {
  const listeners = new Set<() => void>();
  const running = new Map<number, number>();
  const waiting: (() => void)[] = [];
  let started = 0;
  let newest: SharedBalance | null = null;
  return {
    begin() {
      started = Math.max(started + 1, Date.now());
      const order = started;
      running.set(order, Math.min(order, ...running.values()));
      return order;
    },
    end(order: number) {
      const since = running.get(order) ?? order;
      running.delete(order);
      if (running.size === 0)
        for (const resolve of waiting.splice(0)) resolve();
      return since;
    },
    async whenIdle() {
      while (running.size > 0)
        await new Promise<void>((resolve) => waiting.push(resolve));
    },
    started: () => started,
    publish(order: number, funding: BuyerFunding, since = order) {
      if (funding.balanceAtomic === null) return;
      if (newest && order <= newest.order) return;
      newest = { order, since, funding };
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

export type OrderedFunding = {
  order: number;
  since: number;
  funding: BuyerFunding | null;
};

export function withSharedBalance<T extends OrderedFunding>(
  own: T,
  shared: SharedBalance | null,
): T {
  if (
    !own.funding ||
    !shared ||
    shared.order <= own.order ||
    shared.funding.payer !== own.funding.payer ||
    shared.funding.network !== own.funding.network
  )
    return own;
  const { balanceAtomic, solLamports } = shared.funding;
  return {
    ...own,
    order: shared.order,
    since: shared.since,
    funding: {
      ...own.funding,
      balanceAtomic,
      ...(solLamports !== undefined && { solLamports }),
    },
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
