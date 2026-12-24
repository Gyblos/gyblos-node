import type { StoredReceipt } from '@gyblos/node/receipts';
import { RECEIPT_OUTCOMES } from '@gyblos/protocol/constants';

import type { EngineCall } from './engine-stream';
import type { LoopSample } from './loop-sampler';
import type { LoadAnswer } from './stream-ask';

const MIB = 1024 * 1024;

export interface ReceiptUsage {
  buyerNodeId: string;
  inputTokens: number;
  outputTokens: number;
}

export function completedUsage(
  receipts: readonly StoredReceipt[],
): ReceiptUsage[] {
  return receipts.flatMap(({ receipt }) => {
    const { buyerNodeId, usage, outcome } = receipt.seller.record;
    return outcome === RECEIPT_OUTCOMES.COMPLETED
      ? [
          {
            buyerNodeId,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
          },
        ]
      : [];
  });
}

export interface LoadEvidence {
  warmup: readonly LoadAnswer[];
  answers: readonly LoadAnswer[];
  calls: readonly EngineCall[];
  enginePeak: number;
  limit: number | undefined;
  buyerNodeIds: readonly string[];
  receipts: readonly ReceiptUsage[];
  samples: readonly LoopSample[];
}

const round = (value: number, digits = 1) => Number(value.toFixed(digits));
function quantile(values: readonly number[], share: number) {
  const sorted = [...values].sort((left, right) => left - right);
  const value = sorted[Math.ceil(share * sorted.length) - 1] ?? sorted[0];
  return value === undefined ? null : round(value);
}
const sum = (values: readonly number[]) =>
  values.reduce((total, value) => total + value, 0);

function tokenPairs(pairs: readonly (readonly [number, number])[]) {
  return pairs.map((pair) => pair.join('/')).sort();
}

export function missing(expected: readonly string[], found: readonly string[]) {
  const rest = [...found];
  return expected.filter((value) => {
    const at = rest.indexOf(value);
    if (at < 0) return true;
    rest.splice(at, 1);
    return false;
  });
}

function answered(evidence: LoadEvidence) {
  return evidence.answers.filter((answer) => answer.error === null);
}

function comparisons(evidence: LoadEvidence) {
  const good = answered(evidence);
  const callOf = (answer: LoadAnswer) =>
    evidence.calls.find((call) => call.tag === answer.tag && !call.cut);
  const pairOf = (answer: LoadAnswer) =>
    [answer.inputTokens ?? -1, answer.outputTokens ?? -1] as const;
  const receiptRows = evidence.buyerNodeIds.map((nodeId, buyer) => ({
    buyer,
    answered: tokenPairs(
      [...evidence.warmup, ...good]
        .filter((row) => row.buyer === buyer)
        .map(pairOf),
    ),
    stored: tokenPairs(
      evidence.receipts
        .filter((row) => row.buyerNodeId === nodeId)
        .map((row) => [row.inputTokens, row.outputTokens] as const),
    ),
  }));
  const paid = good.filter((answer) => answer.approvedAtomic !== null);
  const channelGaps = [...new Set(paid.map((answer) => answer.buyer))].filter(
    (buyer) => {
      const rows = paid
        .filter((answer) => answer.buyer === buyer)
        .sort((left, right) => left.endedMs - right.endedMs);
      const approved = rows.reduce(
        (total, answer) => total + BigInt(answer.approvedAtomic ?? '0'),
        BigInt(
          evidence.warmup.find((answer) => answer.buyer === buyer)
            ?.cumulativeAtomic ?? '0',
        ),
      );
      return approved !== BigInt(rows.at(-1)?.cumulativeAtomic ?? '-1');
    },
  );
  const usageOf = (answer: LoadAnswer) => {
    const call = callOf(answer);
    return {
      input: (answer.inputTokens ?? 0) - (call?.inputTokens ?? 0),
      output: (answer.outputTokens ?? 0) - (call?.outputTokens ?? 0),
      finish: call?.finish ?? null,
      tag: answer.tag,
    };
  };
  return {
    textMismatches: good
      .filter((answer) => callOf(answer)?.text !== answer.text)
      .map((answer) => answer.tag),
    tokenDifferences: good
      .map(usageOf)
      .filter((row) => row.input !== 0 || row.output !== 0),
    receiptsMissing: receiptRows.flatMap(({ buyer, answered, stored }) =>
      missing(answered, stored).map((tokens) => `buyer ${buyer}: ${tokens}`),
    ),
    receiptsWithoutAnswer: receiptRows.flatMap(({ buyer, answered, stored }) =>
      missing(stored, answered).map((tokens) => `buyer ${buyer}: ${tokens}`),
    ),
    limitExceeded: evidence.enginePeak > (evidence.limit ?? Infinity),
    paidAnswers: paid.length,
    channelTotalsWrong: channelGaps.length,
  };
}

export function loadReport(evidence: LoadEvidence) {
  const good = answered(evidence);
  const started = Math.min(...evidence.answers.map((row) => row.startedMs));
  const wallMs =
    Math.max(...evidence.answers.map((row) => row.endedMs)) - started;
  const errors: Record<string, number> = {};
  for (const { error } of evidence.answers)
    if (error) errors[error] = (errors[error] ?? 0) + 1;
  const speeds = good.flatMap((row) =>
    row.firstTextMs === null || (row.outputTokens ?? 0) < 2
      ? []
      : [
          ((row.outputTokens! - 1) * 1000) /
            Math.max(1, row.endedMs - row.firstTextMs),
        ],
  );
  const waits = good.map(
    (row) => (row.firstTextMs ?? row.endedMs) - row.startedMs,
  );
  const engineSpeeds = evidence.calls.flatMap((call) =>
    call.firstTextMs === null || call.endedMs === null || !call.outputTokens
      ? []
      : [
          ((call.outputTokens - 1) * 1000) /
            Math.max(1, call.endedMs - call.firstTextMs),
        ],
  );
  const reading = evidence.calls.flatMap((call) =>
    call.readTokensPerSecond === null ? [] : [call.readTokensPerSecond],
  );
  return {
    requests: evidence.answers.length,
    answered: good.length,
    errors,
    wallMs: Math.round(wallMs),
    enginePeak: evidence.enginePeak,
    engineCalls: evidence.calls.length,
    engineErrors: evidence.calls.filter(
      (call) => call.cut || call.status !== 200,
    ).length,
    firstTextMs: { median: quantile(waits, 0.5), max: quantile(waits, 1) },
    tokensPerSecond: {
      total: round(
        (sum(good.map((row) => row.outputTokens ?? 0)) * 1000) / wallMs,
      ),
      perBuyerMedian: quantile(speeds, 0.5),
      perBuyerMin: quantile(speeds, 0),
    },
    engineTokensPerSecond: {
      perRequestMedian: quantile(engineSpeeds, 0.5),
      perRequestMin: quantile(engineSpeeds, 0),
    },
    engineReadTokensPerSecond: {
      median: quantile(reading, 0.5),
      min: quantile(reading, 0),
    },
    seller: {
      peakRssMib: round(
        Math.max(0, ...evidence.samples.map((row) => row.rssBytes)) / MIB,
      ),
      maxLoopDelayMs: round(
        Math.max(0, ...evidence.samples.map((row) => row.maxMs)),
      ),
    },
    checks: comparisons(evidence),
  };
}

const INFORMATIVE: readonly string[] = ['paidAnswers', 'tokenDifferences'];

export function loadProblems(
  report: Pick<ReturnType<typeof loadReport>, 'answered' | 'checks'>,
  charges: Record<string, readonly string[]>,
  afterLoad: readonly {
    answered: boolean;
    after: { reservedAtomic: string; unresolved: number };
  }[],
) {
  const found = Object.entries({ ...report.checks, ...charges }).filter(
    ([name, value]) =>
      !INFORMATIVE.includes(name) &&
      (Array.isArray(value) ? value.length > 0 : Boolean(value)),
  );
  return [
    ...(report.answered ? [] : ['nothingAnswered']),
    ...found.map(([name]) => name),
    ...(afterLoad.every((row) => row.answered) ? [] : ['notRecovered']),
    ...(afterLoad.every(
      ({ after }) => after.reservedAtomic === '0' && after.unresolved === 0,
    )
      ? []
      : ['stillReserved']),
  ];
}
