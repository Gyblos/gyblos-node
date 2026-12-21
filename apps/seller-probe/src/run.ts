import {
  FREE_EXECUTION_CODES,
  type FreeExecutionCode,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import {
  FREE_ATOMIC,
  SELLER_PROBE_CODES,
  SELLER_PROBE_OUTCOMES,
  SellerProbeError,
  type SellerProbeCode,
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

const LIMIT_CODES: readonly FreeExecutionCode[] = [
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

export function stopped(signal: AbortSignal) {
  if (signal.aborted)
    throw new SellerProbeError(SELLER_PROBE_CODES.RUN_TIMEOUT);
}

async function probe<Winner extends { quote: ProbeQuote }>(
  target: ProbeTarget,
  ports: ProbePorts<Winner>,
  signal: AbortSignal,
): Promise<SellerProbeOutcome> {
  let winner: Winner;
  try {
    winner = await ports.select(target, signal);
  } catch (error) {
    stopped(signal);
    return error instanceof SellerProbeError &&
      error.code === SELLER_PROBE_CODES.AUTH_REQUIRED
      ? SELLER_PROBE_OUTCOMES.AUTH_REQUIRED
      : SELLER_PROBE_OUTCOMES.UNAVAILABLE;
  }
  if (!freeQuote(winner.quote)) return SELLER_PROBE_OUTCOMES.PAID_REFUSED;
  try {
    return (await ports.execute(winner, target, signal))
      ? SELLER_PROBE_OUTCOMES.COMPLETED
      : SELLER_PROBE_OUTCOMES.UNAVAILABLE;
  } catch (error) {
    stopped(signal);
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
    [SELLER_PROBE_OUTCOMES.COMPLETED]: 0,
    [SELLER_PROBE_OUTCOMES.LIMITED]: 0,
    [SELLER_PROBE_OUTCOMES.UNAVAILABLE]: 0,
    [SELLER_PROBE_OUTCOMES.FAILED]: 0,
    [SELLER_PROBE_OUTCOMES.PAID_REFUSED]: 0,
    [SELLER_PROBE_OUTCOMES.AUTH_REQUIRED]: 0,
  };
  const measure = ports.measure ?? ((run) => run());
  for (const target of targets) {
    stopped(signal);
    summary[await measure(() => probe(target, ports, signal))] += 1;
  }
  return summary;
}

export function runResult(summary: ProbeSummary): {
  ok: boolean;
  code?: SellerProbeCode;
} {
  if (summary[SELLER_PROBE_OUTCOMES.COMPLETED] > 0) return { ok: true };
  const attempted = Object.values(summary).reduce(
    (total, count) => total + count,
    0,
  );
  return {
    ok: false,
    code:
      attempted > 0 &&
      summary[SELLER_PROBE_OUTCOMES.AUTH_REQUIRED] === attempted
        ? SELLER_PROBE_CODES.AUTH_REQUIRED
        : SELLER_PROBE_CODES.NO_PROBE_COMPLETED,
  };
}
