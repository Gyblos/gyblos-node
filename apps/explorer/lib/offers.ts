import { PAGES, RANGE } from './constants';
import type { DiscoverySnapshot, OfferedModel, Seller } from './discovery';
import { rangeValue, type RangeDays } from './range';

interface PaidPrice {
  lowest: bigint;
  above: boolean;
}
export interface ModelOffers {
  modelId: string;
  variant: string | null;
  quantization: string | null;
  sellers: number;
  free: number;
  input: PaidPrice | null;
  output: PaidPrice | null;
  context: number;
}
// A model's identity as published: the same id with another variant or quantization is another model.
export const modelKey = (model: {
  modelId: string;
  variant: string | null;
  quantization: string | null;
}) => JSON.stringify([model.modelId, model.variant, model.quantization]);
type ModelIdentity = Pick<OfferedModel, 'modelId' | 'variant' | 'quantization'>;

export function modelListed(
  snapshot: Pick<DiscoverySnapshot, 'error' | 'models' | 'sellers'>,
  model: ModelIdentity,
): boolean {
  if (snapshot.error) return false;
  if (
    model.variant === null &&
    model.quantization === null &&
    Object.hasOwn(snapshot.models, model.modelId)
  )
    return true;
  const key = modelKey(model);
  return snapshot.sellers.some((seller) =>
    seller.models.some((offer) => modelKey(offer) === key),
  );
}

export function modelEvidenced(evidence: {
  listed: boolean;
  active: boolean;
  priced: boolean;
  observed: boolean;
  demanded: boolean;
}): boolean {
  return (
    evidence.listed ||
    evidence.active ||
    evidence.priced ||
    evidence.observed ||
    evidence.demanded
  );
}

export function modelHref(model: ModelIdentity, days?: RangeDays) {
  const slug = encodeURIComponent(modelKey(model))
    .replaceAll('~', '%7E')
    .replaceAll('%', '~');
  const params = new URLSearchParams();
  if (days && days !== RANGE.defaultDays)
    params.set(RANGE.param, rangeValue(days));
  const search = params.toString();
  return `${PAGES.models}/${slug}${search ? `?${search}` : ''}`;
}

const MODEL_FIELDS = 3;

export function modelFromSlug(slug: string): ModelIdentity | null {
  try {
    const fields: unknown = JSON.parse(
      decodeURIComponent(slug.replaceAll('~', '%')),
    );
    if (!Array.isArray(fields) || fields.length !== MODEL_FIELDS) return null;
    const [modelId, variant, quantization]: unknown[] = fields;
    if (
      typeof modelId !== 'string' ||
      !modelId ||
      (variant !== null && typeof variant !== 'string') ||
      (quantization !== null && typeof quantization !== 'string')
    )
      return null;
    return { modelId, variant, quantization };
  } catch {
    return null;
  }
}
const isFree = (model: OfferedModel) =>
  model.pricing.inputAtomicPerMtok === '0' &&
  model.pricing.outputAtomicPerMtok === '0';

export const uptimeRatio = (seller: Seller, days: number) =>
  seller.uptime?.windows.find((window) => window.days === days)?.ratio;

type PriceField = keyof OfferedModel['pricing'];
function paidPrice(
  offers: readonly OfferedModel[],
  field: PriceField,
): PaidPrice | null {
  const [first, ...rest] = offers
    .filter((offer) => !isFree(offer))
    .map((offer) => BigInt(offer.pricing[field]));
  if (first === undefined) return null;
  const lowest = rest.reduce(
    (low, value) => (value < low ? value : low),
    first,
  );
  return { lowest, above: [first, ...rest].some((value) => value > lowest) };
}

export function modelOffers(
  offers: readonly OfferedModel[],
): ModelOffers | null {
  const [offer] = offers;
  if (!offer) return null;
  return {
    modelId: offer.modelId,
    variant: offer.variant,
    quantization: offer.quantization,
    sellers: offers.length,
    free: offers.filter(isFree).length,
    input: paidPrice(offers, 'inputAtomicPerMtok'),
    output: paidPrice(offers, 'outputAtomicPerMtok'),
    context: Math.max(...offers.map(({ contextTokens }) => contextTokens)),
  };
}

export function offersByModel(sellers: readonly Pick<Seller, 'models'>[]) {
  const groups = new Map<string, OfferedModel[]>();
  for (const offer of sellers.flatMap((seller) => seller.models)) {
    const key = modelKey(offer);
    groups.set(key, [...(groups.get(key) ?? []), offer]);
  }
  return new Map(
    [...groups].flatMap(([key, offers]) => {
      const model = modelOffers(offers);
      return model ? [[key, model] as const] : [];
    }),
  );
}
