import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { OVERBILLED_KINDS, type OverbilledKind } from '@gyblos/node/constants';

import { OVERBILLED_SELLER } from './overbilled-constants';

interface Overbilled {
  seen: number[];
  stoppedUntil: number;
}
export type OverbilledSellers = Map<string, Overbilled>;

const recent = ({ seen }: Overbilled) =>
  seen.filter((at) => Date.now() - at < OVERBILLED_SELLER.rememberMs);

export function noteOverbilled(
  sellers: OverbilledSellers,
  nodeId: string,
  kind: OverbilledKind,
) {
  const known = sellers.get(nodeId) ?? { seen: [], stoppedUntil: 0 };
  const seen = [...recent(known), Date.now()].slice(
    -OVERBILLED_SELLER.answersToStop,
  );
  const stops =
    kind === OVERBILLED_KINDS.INPUT ||
    seen.length === OVERBILLED_SELLER.answersToStop;
  sellers.delete(nodeId);
  if (sellers.size >= BATCH_SESSION_DEFAULTS.maxSessions) {
    const oldest = sellers.keys().next();
    if (!oldest.done) sellers.delete(oldest.value);
  }
  sellers.set(nodeId, {
    seen,
    stoppedUntil: stops
      ? Date.now() + OVERBILLED_SELLER.stopMs
      : known.stoppedUntil,
  });
}

export const stoppedForOverbilling = (
  sellers: OverbilledSellers | undefined,
  nodeId: string,
) => (sellers?.get(nodeId)?.stoppedUntil ?? 0) > Date.now();

export const overbilledStops = (sellers: OverbilledSellers | undefined) =>
  [...(sellers?.keys() ?? [])].filter((nodeId) =>
    stoppedForOverbilling(sellers, nodeId),
  );

export function overbilledLately(
  sellers: OverbilledSellers | undefined,
  nodeId: string,
) {
  const known = sellers?.get(nodeId);
  return known !== undefined && recent(known).length > 0;
}
