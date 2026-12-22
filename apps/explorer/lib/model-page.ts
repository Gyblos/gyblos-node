import { valuePoints } from './chart-points';
import type { ModelStat, NetworkDay } from './collector-shape';
import { DISPLAY } from './constants';
import type { OfferedModel, Seller } from './discovery';
import { modelEvidenced, modelKey, modelListed, uptimeRatio } from './offers';
import type { Slot } from './range';

export interface ModelNow {
  sellers: number;
  free: number;
  paid: number;
  minInput: bigint | null;
  minOutput: bigint | null;
  context: number;
  weekUptime: number | null;
}
const isFree = (offer: OfferedModel) =>
  offer.pricing.inputAtomicPerMtok === '0' &&
  offer.pricing.outputAtomicPerMtok === '0';
const lowest = (values: bigint[]) =>
  values.length
    ? values.reduce((low, value) => (value < low ? value : low))
    : null;

export function modelNow(
  offers: readonly { seller: Seller; offer: OfferedModel }[],
): ModelNow {
  const paid = offers.filter(({ offer }) => !isFree(offer));
  const uptimes = offers.flatMap(({ seller }) => {
    const ratio = uptimeRatio(seller, DISPLAY.weekWindow);
    return ratio === undefined ? [] : [ratio];
  });
  return {
    sellers: new Set(offers.map(({ seller }) => seller.nodeId)).size,
    free: offers.length - paid.length,
    paid: paid.length,
    minInput: lowest(
      paid.map(({ offer }) => BigInt(offer.pricing.inputAtomicPerMtok)),
    ),
    minOutput: lowest(
      paid.map(({ offer }) => BigInt(offer.pricing.outputAtomicPerMtok)),
    ),
    context: Math.max(0, ...offers.map(({ offer }) => offer.contextTokens)),
    weekUptime: uptimes.length
      ? uptimes.reduce((sum, ratio) => sum + ratio, 0) / uptimes.length
      : null,
  };
}

export function modelEvidence({
  model,
  discovery,
  collector,
  complete,
  history,
}: {
  model: {
    modelId: string;
    variant: string | null;
    quantization: string | null;
  };
  discovery: Parameters<typeof modelListed>[0];
  collector: { models: readonly ModelStat[] };
  complete: { models: readonly ModelStat[]; days: readonly NetworkDay[] };
  history: { series: readonly unknown[] };
}): { evidenced: boolean; observed: ModelStat | undefined } {
  const key = modelKey(model);
  const exact = (models: readonly ModelStat[]) =>
    models.find((item) => modelKey(item) === key);
  const observed = exact(complete.models);
  const evidenced = modelEvidenced({
    listed: modelListed(discovery, model),
    active: Boolean(exact(collector.models)),
    priced: history.series.length > 0,
    observed: Boolean(observed),
    demanded:
      model.variant === null &&
      model.quantization === null &&
      complete.days.some((row) =>
        row.demand.some((entry) => entry.modelId === model.modelId),
      ),
  });
  return { evidenced, observed };
}

interface RequestSide {
  requests: { headline: number };
}
type ModelRequests = Parameters<typeof modelKey>[0] & {
  paid: RequestSide | null;
  free: RequestSide | null;
};
interface SellerRequests {
  models: readonly ModelRequests[];
  days: readonly Pick<ModelRequests, 'paid' | 'free'>[];
  error: string | null;
}

const headline = (side: RequestSide | null) => side?.requests.headline ?? 0;

export function modelRequestPoints(
  slots: readonly Slot[],
  model: ModelRequests | undefined,
  sellers: readonly SellerRequests[],
) {
  if (!model || !sellers.length) return null;
  const key = modelKey(model);
  const alone = sellers.every(
    (seller) =>
      !seller.error && seller.models.every((item) => modelKey(item) === key),
  );
  const daily = slots.map((_slot, index) =>
    (['paid', 'free'] as const).map((side) =>
      sellers.reduce(
        (sum, seller) => sum + headline(seller.days[index]?.[side] ?? null),
        0,
      ),
    ),
  );
  const total = (series: number) =>
    daily.reduce((sum, values) => sum + (values[series] ?? 0), 0);
  if (
    !alone ||
    total(0) !== headline(model.paid) ||
    total(1) !== headline(model.free)
  )
    return null;
  return valuePoints(slots, (index) => ({ values: daily[index] ?? [] }));
}
