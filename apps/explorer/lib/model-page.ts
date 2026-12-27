import { valuePoints } from './chart-points';
import type { ModelStat, NetworkDay } from './collector-shape';
import type { CoverageState } from './constants';
import { modelEvidenced, modelKey, modelListed } from './offers';
import { measured } from './overview-activity';
import type { Slot } from './range';
import { bucketNote } from './usage';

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
  days: readonly (Pick<ModelRequests, 'paid' | 'free'> & {
    coverage: CoverageState | null;
  })[];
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
    (['paid', 'free'] as const).map((side) => {
      const rows = sellers.map((seller) => seller.days[index]);
      return rows.every((row) => row?.[side] || measured(row?.coverage))
        ? rows.reduce((sum, row) => sum + headline(row?.[side] ?? null), 0)
        : null;
    }),
  );
  const total = (series: number) =>
    daily.reduce((sum, values) => sum + (values[series] ?? 0), 0);
  if (
    !alone ||
    total(0) !== headline(model.paid) ||
    total(1) !== headline(model.free)
  )
    return null;
  return valuePoints(slots, (index) => {
    const coverage = sellers[0]?.days[index]?.coverage ?? null;
    const note = bucketNote(coverage, slots[index]?.note);
    return { values: daily[index] ?? [], ...(note ? { note } : {}) };
  });
}
