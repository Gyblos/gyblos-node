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
