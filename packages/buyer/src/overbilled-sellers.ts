import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { OVERBILLED_KINDS, type OverbilledKind } from '@gyblos/node/constants';

import { OVERBILLED_SELLER } from './overbilled-constants';

interface Overbilled {
  seen: number[];
  slightAt: number;
  stoppedAt: number;
}
export type OverbilledSellers = Map<string, Overbilled>;

const within = (at: number, ms: number) => {
  const passed = Date.now() - at;
  return passed >= 0 && passed < ms;
};
const recent = ({ seen }: Overbilled) =>
  seen.filter((at) => within(at, OVERBILLED_SELLER.rememberMs));

export function noteOverbilled(
  sellers: OverbilledSellers,
  nodeId: string,
  kind: OverbilledKind,
) {
  const known = sellers.get(nodeId) ?? {
    seen: [],
    slightAt: -Infinity,
    stoppedAt: -Infinity,
  };
  const now = Date.now();
  const slight = kind === OVERBILLED_KINDS.SLIGHT;
  const seen = [...recent(known), ...(slight ? [] : [now])].slice(
    -OVERBILLED_SELLER.answersToStop,
  );
  const stops =
    kind === OVERBILLED_KINDS.IMPOSSIBLE ||
    (!slight && seen.length === OVERBILLED_SELLER.answersToStop);
  sellers.delete(nodeId);
  if (sellers.size >= BATCH_SESSION_DEFAULTS.maxSessions) {
    const oldest = sellers.keys().next();
    if (!oldest.done) sellers.delete(oldest.value);
  }
  sellers.set(nodeId, {
    seen,
    slightAt: slight ? now : known.slightAt,
    stoppedAt: stops ? now : known.stoppedAt,
  });
}

export const stoppedForOverbilling = (
  sellers: OverbilledSellers | undefined,
  nodeId: string,
) =>
  within(
    sellers?.get(nodeId)?.stoppedAt ?? -Infinity,
    OVERBILLED_SELLER.stopMs,
  );

export const overbilledUntil = (
  sellers: OverbilledSellers | undefined,
  nodeId: string,
) =>
  stoppedForOverbilling(sellers, nodeId)
    ? sellers!.get(nodeId)!.stoppedAt + OVERBILLED_SELLER.stopMs
    : undefined;

export const overbilledStops = (sellers: OverbilledSellers | undefined) =>
  [...(sellers?.keys() ?? [])].filter((nodeId) =>
    stoppedForOverbilling(sellers, nodeId),
  );

export function overbilledLately(
  sellers: OverbilledSellers | undefined,
  nodeId: string,
) {
  const known = sellers?.get(nodeId);
  return (
    known !== undefined &&
    (recent(known).length > 0 ||
      within(known.slightAt, OVERBILLED_SELLER.rememberMs))
  );
}
