import { useRef, useState } from 'react';

export const SELLER_STRATEGY = { AUTO: 'Auto', CHEAPEST: 'Cheapest' } as const;
export type SellerStrategy =
  (typeof SELLER_STRATEGY)[keyof typeof SELLER_STRATEGY];

type Offer = { id: string; free: boolean };
type Pick = { offerId: string; strategy: SellerStrategy };
type Group = {
  name: string;
  offers: readonly { free: boolean }[];
  choosesSeller: boolean;
};
type Shown = { free: boolean; sellers: boolean };
export type ShownModels = {
  opening: number;
  models: ReadonlyMap<string, Shown>;
};

export function sellerPick<T extends Offer>(
  offers: readonly T[],
  cheapest: T | undefined,
  { offerId, strategy }: Pick,
  freeShown: boolean,
) {
  const manual = offers.find(({ id }) => id === offerId);
  const byRate = !offerId && strategy === SELLER_STRATEGY.CHEAPEST;
  const turnedPaid = byRate && freeShown && !cheapest?.free;
  return {
    manual,
    choice: manual ?? (byRate && !turnedPaid ? cheapest : undefined),
    expired: turnedPaid || Boolean(offerId && !manual),
  };
}

export type SellerMemory = { pick?: Pick; freeShown: boolean };

export function sellerMemory(
  before: SellerMemory,
  cheapest: Offer | undefined,
  opening: Pick,
): SellerMemory {
  return {
    pick: before.pick ?? (cheapest && opening),
    freeShown: before.freeShown || !!cheapest?.free,
  };
}

export function useSellerPick<T extends Offer>(
  offers: readonly T[],
  cheapest: T | undefined,
  opening: Pick,
) {
  const memory = useRef<SellerMemory>({ freeShown: false });
  const [, refresh] = useState({});
  memory.current = sellerMemory(memory.current, cheapest, opening);
  const { pick = opening, freeShown } = memory.current;
  const remember = (next: SellerMemory) => {
    memory.current = next;
    refresh({});
  };
  return {
    ...pick,
    ...sellerPick(offers, cheapest, pick, freeShown),
    pickOffer: (offerId: string) =>
      remember({ pick: { ...pick, offerId }, freeShown }),
    pickStrategy: (strategy: SellerStrategy) =>
      remember({
        pick: { offerId: '', strategy },
        freeShown: !!cheapest?.free,
      }),
  };
}

export function shownModels(
  before: ShownModels | undefined,
  opening: number,
  groups: readonly Group[],
): ShownModels {
  const models = new Map(before?.opening === opening ? before.models : []);
  for (const { name, offers, choosesSeller } of groups) {
    const known = models.get(name);
    models.set(name, {
      free: !!known?.free || offers.some(({ free }) => free),
      sellers: !!known?.sellers || choosesSeller,
    });
  }
  return { opening, models };
}

export const turnedPaid = (
  { models }: ShownModels,
  { name, offers }: Omit<Group, 'choosesSeller'>,
) => !!models.get(name)?.free && !offers.some(({ free }) => free);

export const picksUnseen = (shown: ShownModels, group: Group) =>
  !group.choosesSeller &&
  !group.offers.some(({ free }) => free) &&
  (turnedPaid(shown, group) || !!shown.models.get(group.name)?.sellers);

export function useShownModels(opening: number, groups: readonly Group[]) {
  const shown = useRef<ShownModels>(undefined);
  shown.current = shownModels(shown.current, opening, groups);
  return shown.current;
}
