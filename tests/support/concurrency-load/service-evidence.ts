import {
  PUBLIC_RECEIPT_MERGES,
  PUBLIC_RECEIPT_STATUSES,
} from '@gyblos/core/constants';
import {
  classifyPublicReceipt,
  mergePublicReceipt,
  type PublicReceiptEntry,
} from '@gyblos/core/public-receipts';
import { toTelemetryRecord } from '@gyblos/core/telemetry';
import { canonicalJson } from '@gyblos/protocol';
import {
  FREE_EXECUTION_CODES,
  OFFER_PRICING_KINDS,
  RECEIPT_OUTCOMES,
  type ReceiptOutcome,
} from '@gyblos/protocol/constants';
import {
  controlAddress,
  controlAtomic,
  controlInteger,
} from '@gyblos/protocol/control-validation';
import {
  TELEMETRY_EVENTS,
  type TelemetryEvent,
} from '@gyblos/protocol/telemetry';

import { LOAD } from './constants';

interface Evidence {
  receipts: readonly unknown[];
  deposits: readonly { channelId: string; heldAtomic: string }[];
  events?: readonly TelemetryEvent[];
}

interface RequestSummary {
  outcome: ReceiptOutcome;
  totalMs: number;
  cancelledAfterMs: number | null;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  verifiedAtomic: string | null;
}

function counts(usage: { inputTokens: number }, previous?: RequestSummary) {
  const descriptor = Object.getOwnPropertyDescriptor(
    usage,
    'cachedInputTokens',
  );
  return {
    inputTokens: usage.inputTokens,
    cachedInputTokens: descriptor
      ? controlInteger(descriptor.value, 0, usage.inputTokens)
      : previous?.inputTokens === usage.inputTokens
        ? previous.cachedInputTokens
        : null,
  };
}

function terminals(events: readonly TelemetryEvent[]) {
  const rows = new Map<string, RequestSummary>();
  for (const event of events) {
    toTelemetryRecord(event);
    if (
      event.type !== TELEMETRY_EVENTS.COMPLETED &&
      event.type !== TELEMETRY_EVENTS.FAILED
    )
      continue;
    const key = canonicalJson([
      event.sellerNodeId,
      event.buyerNodeId,
      event.requestId,
    ]);
    const done = event.type === TELEMETRY_EVENTS.COMPLETED;
    const cancelled = !done && event.code === FREE_EXECUTION_CODES.CANCELLED;
    const previous = rows.get(key);
    if (previous && (!done || previous.inputTokens !== null)) {
      if (cancelled) previous.cancelledAfterMs ??= event.totalMs;
      if (done && previous.inputTokens === event.usage.inputTokens) {
        const current = counts(event.usage);
        previous.cachedInputTokens ??= current.cachedInputTokens;
      }
      continue;
    }
    rows.set(key, {
      outcome: done
        ? RECEIPT_OUTCOMES.COMPLETED
        : cancelled
          ? RECEIPT_OUTCOMES.CANCELLED
          : RECEIPT_OUTCOMES.FAILED,
      totalMs: event.totalMs,
      cancelledAfterMs:
        previous?.cancelledAfterMs ?? (cancelled ? event.totalMs : null),
      ...(done
        ? counts(event.usage)
        : { inputTokens: null, cachedInputTokens: null }),
      verifiedAtomic: null,
    });
  }
  return rows;
}

async function verified(receipts: readonly unknown[]) {
  const entries = new Map<string, PublicReceiptEntry>();
  let unit: string | undefined;
  for (const receipt of receipts) {
    const incoming = await classifyPublicReceipt(receipt);
    const { pricing } = incoming.receipt.seller.record;
    if (pricing.kind === OFFER_PRICING_KINDS.PAID) {
      const current = canonicalJson([pricing.network, pricing.asset]);
      if (unit && unit !== current) throw new Error('Mixed receipt assets');
      unit = current;
    }
    const { merge, entry } = mergePublicReceipt(
      entries.get(incoming.key) ?? null,
      incoming,
    );
    if (
      merge === PUBLIC_RECEIPT_MERGES.BUYER_CONFLICT ||
      merge === PUBLIC_RECEIPT_MERGES.SELLER_CONFLICT
    )
      throw new Error('Conflicting signed receipts');
    entries.set(incoming.key, entry);
  }
  return entries;
}

function openFunds(deposits: Evidence['deposits']) {
  const balances = new Map<string, bigint>();
  for (const { channelId, heldAtomic } of deposits) {
    const id = controlAddress(channelId);
    const amount = BigInt(controlAtomic(heldAtomic));
    if (balances.has(id) && balances.get(id) !== amount)
      throw new Error('Conflicting channel balances');
    balances.set(id, amount);
  }
  const held = [...balances.values()].filter((value) => value > 0n);
  return {
    openChannels: held.length,
    openDepositsAtomic: String(held.reduce((sum, value) => sum + value, 0n)),
  };
}

function summary(requests: RequestSummary[]) {
  const measured = requests.filter((row) => row.cachedInputTokens !== null);
  const cancelled = requests.filter((row) => row.cancelledAfterMs !== null);
  const complete = requests.filter(
    (row) => row.outcome === RECEIPT_OUTCOMES.COMPLETED,
  );
  return {
    requests: requests.length,
    completed: complete.length,
    cancelled: cancelled.length,
    totalMs: requests.reduce(
      (sum, row) => controlInteger(sum + row.totalMs),
      0,
    ),
    cacheMeasured: measured.length,
    cacheUnknown: requests.length - measured.length,
    measuredInputTokens: measured.reduce(
      (sum, row) => controlInteger(sum + row.inputTokens!),
      0,
    ),
    cachedInputTokens: measured.reduce(
      (sum, row) => controlInteger(sum + row.cachedInputTokens!),
      0,
    ),
    unverified: requests.filter((row) => row.verifiedAtomic === null).length,
    verifiedAtomic: String(
      requests.reduce(
        (sum, row) => sum + BigInt(row.verifiedAtomic ?? '0'),
        0n,
      ),
    ),
  };
}

export async function serviceEvidence({
  receipts,
  deposits,
  events = [],
}: Evidence) {
  if (
    receipts.length + deposits.length + events.length >
    LOAD.maxServiceSamples
  )
    throw new Error('Too many service samples');
  const rows = terminals(events);
  for (const [key, entry] of await verified(receipts)) {
    const { outcome, usage, timing, amountAtomic } =
      entry.receipt.seller.record;
    rows.set(key, {
      outcome,
      totalMs: timing.totalMs,
      cancelledAfterMs:
        rows.get(key)?.cancelledAfterMs ??
        (outcome === RECEIPT_OUTCOMES.CANCELLED ? timing.totalMs : null),
      ...counts(usage, rows.get(key)),
      verifiedAtomic:
        entry.status === PUBLIC_RECEIPT_STATUSES.BILATERAL
          ? amountAtomic
          : null,
    });
  }
  const requests = [...rows.values()];
  return {
    requests,
    summary: { ...summary(requests), ...openFunds(deposits) },
  };
}

type Report = Awaited<ReturnType<typeof serviceEvidence>>;
export function compareServiceEvidence(before: Report, after: Report) {
  const left = before.summary;
  const right = after.summary;
  return {
    before: left,
    after: right,
    change: {
      requests: right.requests - left.requests,
      cancelled: right.cancelled - left.cancelled,
      totalMs: right.totalMs - left.totalMs,
      cacheMeasured: right.cacheMeasured - left.cacheMeasured,
      cacheUnknown: right.cacheUnknown - left.cacheUnknown,
      verifiedAtomic: String(
        BigInt(right.verifiedAtomic) - BigInt(left.verifiedAtomic),
      ),
      openDepositsAtomic: String(
        BigInt(right.openDepositsAtomic) - BigInt(left.openDepositsAtomic),
      ),
    },
  };
}
