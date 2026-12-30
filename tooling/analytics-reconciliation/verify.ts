import { percentiles } from '@gyblos/gateway/performance';
import {
  ANALYSIS,
  captureTotals,
  LIMITS,
} from '@gyblos/gateway/reconciliation';
import type { ChainRpc } from '@gyblos/metrics-collector/chain/rpc';

import { ERRORS, PATH, PAYOUT } from './constants';
import { collectEvidence, type Evidence, type Line } from './evidence';
import { finalized, type Finality } from './finality';
import { auditInput } from './inputs';

function ranks(samples: number[]) {
  const { p50, p90, p95 } = percentiles(samples);
  return samples.length ? { p50, p90, p95 } : null;
}
function covered(row: Line, state: Finality | null) {
  if (!state) return null;
  if (state.settled >= row.end) return row.approved;
  if (row.parts) {
    let settled = 0n;
    for (const { base, end } of row.parts) {
      if (state.settled <= base) break;
      settled += (state.settled < end ? state.settled : end) - base;
    }
    return settled;
  }
  return state.settled > row.base ? state.settled - row.base : 0n;
}
function summary(evidence: Evidence, state: Finality | null) {
  const { source, lines, amount } = evidence;
  const captured = lines.reduce(
    (sum, line) => sum + (line.capture?.cost ?? 0),
    0,
  );
  if (!Number.isSafeInteger(captured)) throw Error(ERRORS.REJECTED);
  const requests = lines.map((row) => ({
    ordinal: row.ordinal,
    proof: row.proof,
    input: row.input,
    output: row.output,
    cachedInputTokens: row.cachedInputTokens,
    approvedAtomic: String(row.approved),
    settledAtomic: covered(row, state)?.toString() ?? null,
    firstTokenMs: row.timing?.firstTokenMs ?? null,
    totalMs: row.timing?.totalMs ?? null,
    capturedMicros: row.capture?.cost ?? null,
  }));
  return {
    source,
    maxInFlight: source === PATH.GATEWAY ? null : evidence.maxInFlight,
    requests,
    approvedAtomic: String(amount),
    capturedMicros: source !== PATH.DIRECT ? captured : null,
    firstTokenMs: ranks(
      requests.flatMap((row) =>
        row.firstTokenMs === null ? [] : [row.firstTokenMs],
      ),
    ),
    totalMs: ranks(
      requests.flatMap((row) => (row.totalMs === null ? [] : [row.totalMs])),
    ),
    depositAtomic: state?.deposit.toString() ?? null,
    settledAtomic: state?.settled.toString() ?? null,
    pendingAtomic: state ? String(amount - state.settled) : null,
    sellerReceivedAtomic: state?.delivered.toString() ?? null,
    feeReceivedAtomic: state?.fees.toString() ?? null,
    refundedAtomic: state?.refund.toString() ?? null,
    payout: state?.payout ?? PAYOUT.UNVERIFIED,
  };
}
async function statement(
  all: Evidence[],
  states: Finality[],
  through: number,
  asOf: number,
) {
  if (
    states.length !== all.length ||
    all.some((row) => row.source === PATH.DIRECT)
  )
    return null;
  let settledAtomic = 0;
  let mismatch = false;
  let distributed = true;
  const captures = all.flatMap(({ lines }, i) =>
    lines.flatMap((line) => {
      if (
        !line.capture ||
        line.capture.resolved < through - LIMITS.day ||
        line.capture.resolved >= through
      )
        return [];
      const state = states[i];
      if (!state) throw Error(ERRORS.UNAVAILABLE);
      settledAtomic += Number(covered(line, state));
      mismatch ||= state.payout === PAYOUT.MISMATCH;
      distributed &&= state.payout === PAYOUT.MATCHED;
      return [line.capture];
    }),
  );
  if (!captures.length || captures.length > ANALYSIS.maxAuditRows) return null;
  const totals = await captureTotals(captures, through);
  return { ...totals, asOf, settledAtomic, mismatch, distributed };
}
export async function reconcile(input: unknown, now: number, rpc?: ChainRpc) {
  const { through, all } = await (async () => {
    try {
      const { through, channels } = auditInput(input, now);
      return { through, all: await collectEvidence(channels, now) };
    } catch {
      throw Error(ERRORS.REJECTED);
    }
  })();
  const states: Finality[] = [];
  try {
    if (rpc) for (const data of all) states.push(await finalized(data, rpc));
  } catch {
    throw Error(ERRORS.UNAVAILABLE);
  }
  const channels = all.map((data, i) => summary(data, states[i] ?? null));
  return {
    asOf: now,
    channels,
    statement: await statement(all, states, through, now),
  };
}
