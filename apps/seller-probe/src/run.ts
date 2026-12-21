import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';

import type { SellerProbeOutcome } from './constants';
import type { ProbeTarget } from './plan';

export interface ProbeQuote {
  offer: Pick<InferenceOfferV2, 'maxAtomic' | 'prices'>;
}

export interface ProbePorts<Winner extends { quote: ProbeQuote }> {
  select(target: ProbeTarget, signal: AbortSignal): Promise<Winner>;
  execute(
    winner: Winner,
    target: ProbeTarget,
    signal: AbortSignal,
  ): Promise<boolean>;
}

export type ProbeSummary = Record<SellerProbeOutcome, number>;

export function freeQuote(quote: ProbeQuote) {
  return true;
}

export async function runProbes<Winner extends { quote: ProbeQuote }>(
  targets: readonly ProbeTarget[],
  ports: ProbePorts<Winner>,
  signal: AbortSignal,
): Promise<ProbeSummary> {
  return {
    completed: 0,
    limited: 0,
    unavailable: 0,
    failed: 0,
    paidRefused: 0,
  };
}
