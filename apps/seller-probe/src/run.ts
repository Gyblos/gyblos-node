import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import {
  FREE_ATOMIC,
  SELLER_PROBE_OUTCOMES,
  type SellerProbeOutcome,
} from './constants';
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
  measure?<T>(run: () => Promise<T>): Promise<T>;
}

export type ProbeSummary = Record<SellerProbeOutcome, number>;

const LIMIT_CODES: readonly string[] = [
  FREE_EXECUTION_CODES.DAILY_CAP,
  FREE_EXECUTION_CODES.BUYER_CAP,
  FREE_EXECUTION_CODES.BUSY,
];

export function freeQuote(quote: ProbeQuote) {
  return (
    quote.offer.maxAtomic === FREE_ATOMIC &&
    quote.offer.prices.inputAtomicPerMtok === FREE_ATOMIC &&
    quote.offer.prices.outputAtomicPerMtok === FREE_ATOMIC
  );
}

async function probe<Winner extends { quote: ProbeQuote }>(
  target: ProbeTarget,
  ports: ProbePorts<Winner>,
  signal: AbortSignal,
): Promise<SellerProbeOutcome> {
  let winner: Winner;
  try {
    winner = await ports.select(target, signal);
  } catch {
    signal.throwIfAborted();
    return SELLER_PROBE_OUTCOMES.UNAVAILABLE;
  }
  if (!freeQuote(winner.quote)) return SELLER_PROBE_OUTCOMES.PAID_REFUSED;
  try {
    return (await ports.execute(winner, target, signal))
      ? SELLER_PROBE_OUTCOMES.COMPLETED
      : SELLER_PROBE_OUTCOMES.UNAVAILABLE;
  } catch (error) {
    signal.throwIfAborted();
    return error instanceof FreeClientError &&
      error.remote &&
      LIMIT_CODES.includes(error.code)
      ? SELLER_PROBE_OUTCOMES.LIMITED
      : SELLER_PROBE_OUTCOMES.FAILED;
  }
}

export async function runProbes<Winner extends { quote: ProbeQuote }>(
  targets: readonly ProbeTarget[],
  ports: ProbePorts<Winner>,
  signal: AbortSignal,
): Promise<ProbeSummary> {
  const summary: ProbeSummary = {
    completed: 0,
    limited: 0,
    unavailable: 0,
    failed: 0,
    paidRefused: 0,
  };
  for (const target of targets)
    summary[await probe(target, ports, signal)] += 1;
  return summary;
}
