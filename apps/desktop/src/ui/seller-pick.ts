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
  cheapest: T,
  { offerId, strategy }: Pick,
  freeShown: boolean,
) {
  const manual = offers.find(({ id }) => id === offerId);
  const byRate = !offerId && strategy === SELLER_STRATEGY.CHEAPEST;
  const turnedPaid = byRate && freeShown && !cheapest.free;
  return {
    manual,
    choice: manual ?? (byRate && !turnedPaid ? cheapest : undefined),
    expired: turnedPaid || Boolean(offerId && !manual),
  };
}

export type FreeShown = { name: string | undefined; free: boolean };

export function freeWasShown(
  before: FreeShown | undefined,
  name: string | undefined,
  offers: readonly { free: boolean }[],
): FreeShown {
  const known = before?.name === name && !!before?.free;
  return { name, free: known || offers.some(({ free }) => free) };
}

export function useFreeShown(
  name: string | undefined,
  offers: readonly { free: boolean }[],
) {
  const shown = useRef<FreeShown>(undefined);
  shown.current = freeWasShown(shown.current, name, offers);
  return shown.current.free;
}

export function useSellerPick<T extends Offer>(
  offers: readonly T[],
  cheapest: T,
  freeAtOpening: boolean,
  initial: Pick,
) {
  const [picked, setPicked] = useState(initial);
  const freeShown = useRef(freeAtOpening);
  if (cheapest.free) freeShown.current = true;
  return {
    ...picked,
    ...sellerPick(offers, cheapest, picked, freeShown.current),
    pickOffer: (offerId: string) => setPicked({ ...picked, offerId }),
    pickStrategy: (strategy: SellerStrategy) => {
      freeShown.current = cheapest.free;
      setPicked({ offerId: '', strategy });
    },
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
