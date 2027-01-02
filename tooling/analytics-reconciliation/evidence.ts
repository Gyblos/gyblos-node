import { MAINNET, MAINNET_USDC, PROTOCOL_FEE } from '@gyblos/config/network';
import { chargeUsageV2 } from '@gyblos/core/pricing-v2';
import {
  channelCost,
  grossPrices,
  priceFor,
} from '@gyblos/gateway/managed-pricing';
import { parseBatch, readInvoice } from '@gyblos/gateway/merchant-batch';
import { readCaptures, type Capture } from '@gyblos/gateway/reconciliation';
import {
  CONTROL_METERING_MODES,
  PUBLIC_RECORD_LIMITS,
  RECEIPT_OUTCOMES,
  RECEIPT_VERDICTS,
} from '@gyblos/protocol/constants';
import {
  controlFail,
  controlObject,
} from '@gyblos/protocol/control-validation';
import { verifyReceiptByVersion } from '@gyblos/protocol/receipt';
import {
  receiptIntervals,
  type SplitReceiptChannel,
} from '@gyblos/protocol/receipt-v3';

import { PATH, PROOF } from './constants';
import { verifyVoucher, type Channel, type Pin } from './inputs';

export interface Line {
  ordinal: number;
  id: string;
  input: number;
  output: number;
  cachedInputTokens: number | null;
  approved: bigint;
  base: bigint;
  end: bigint;
  parts?: { base: bigint; end: bigint }[];
  capture: Capture | null;
  timing: {
    started: number;
    duration: number;
    firstTokenMs: number | null;
    totalMs: number;
  } | null;
  proof: (typeof PROOF)[keyof typeof PROOF];
}

function signedParts(channel: SplitReceiptChannel) {
  return receiptIntervals(channel).map(({ baseAtomic, cumulativeAtomic }) => ({
    base: BigInt(baseAtomic),
    end: BigInt(cumulativeAtomic),
  }));
}

async function direct(
  pin: Pin,
  item: unknown,
  ordinal: number,
  now: number,
  link?: Record<string, unknown>,
): Promise<Line> {
  const { seller, buyer } = await verifyReceiptByVersion(item);
  if (!buyer || buyer.record.verdict !== RECEIPT_VERDICTS.AGREED)
    return controlFail();
  const { record } = seller;
  if (!('channel' in record)) return controlFail();
  if (
    link &&
    (link.requestId !== record.requestId ||
      link.executionDigest !== record.requestDigest ||
      link.sellerNodeId !== record.sellerNodeId)
  )
    controlFail();
  const { observed } = buyer.record;
  const { usage, pricing, channel, timing } = record;
  const input = usage.inputTokens;
  const output = usage.outputTokens;
  const approved = BigInt(record.amountAtomic);
  if (
    record.outcome !== RECEIPT_OUTCOMES.COMPLETED ||
    record.sellerNodeId !== pin.seller ||
    record.buyerNodeId !== pin.buyer ||
    record.owner !== pin.owner ||
    record.selection.modelId !== pin.model ||
    channel.channelId !== pin.channel ||
    channel.payer !== pin.payer ||
    channel.protocolFeeBps !== PROTOCOL_FEE.bps ||
    pricing.network !== MAINNET ||
    pricing.asset !== MAINNET_USDC ||
    pricing.prices.inputAtomicPerMtok !== pin.prices.inputAtomicPerMtok ||
    pricing.prices.outputAtomicPerMtok !== pin.prices.outputAtomicPerMtok ||
    pricing.prices.cachedInputAtomicPerMtok !==
      pin.prices.cachedInputAtomicPerMtok ||
    !output ||
    approved === 0n ||
    observed.inputTokens !== input ||
    observed.outputTokens !== output ||
    observed.outputBytes !== record.sizes.outputBytes ||
    timing.receivedAt + timing.totalMs > now
  )
    controlFail();
  const charge = chargeUsageV2(usage, pricing.prices);
  if (
    record.metering === CONTROL_METERING_MODES.DECLARED
      ? approved > charge
      : record.metering !== CONTROL_METERING_MODES.RECOUNTED ||
        approved !== charge
  )
    controlFail();
  return {
    ordinal,
    id: record.requestId,
    input,
    output,
    cachedInputTokens: usage.cachedInputTokens ?? null,
    approved,
    base: BigInt(channel.baseAtomic),
    end: BigInt(channel.cumulativeAtomic),
    ...('gaps' in channel && { parts: signedParts(channel) }),
    capture: null,
    proof: PROOF.RECEIPT,
    timing: {
      started: timing.receivedAt,
      duration: timing.totalMs,
      firstTokenMs: observed.firstTokenMs,
      totalMs: observed.totalMs,
    },
  };
}

function rates(pin: Pin) {
  return {
    ...pin.prices,
    maxInputTokens: PUBLIC_RECORD_LIMITS.maxContextTokens,
    maxOutputTokens: PUBLIC_RECORD_LIMITS.maxContextTokens,
  };
}

function verifiedCharge(pin: Pin, row: Capture, now: number) {
  const price = rates(pin);
  const { input, output, cachedInputTokens } = row;
  const counts = {
    input,
    output,
    ...(cachedInputTokens != null && { cachedInputTokens }),
  };
  const approved = BigInt(row.approved);
  if (
    row.seller !== pin.seller ||
    row.model !== pin.model ||
    row.inputRate !== price.inputAtomicPerMtok ||
    row.outputRate !== price.outputAtomicPerMtok ||
    (row.cachedInputRate ?? undefined) !== price.cachedInputAtomicPerMtok ||
    row.resolved > now ||
    BigInt(row.deposit) < BigInt(row.cumulative) ||
    !output ||
    approved === 0n ||
    approved !== channelCost(price, counts) ||
    row.cost !== priceFor(price, counts)
  )
    controlFail();
  return approved;
}

async function native(
  pin: Pin,
  item: unknown,
  ordinal: number,
  now: number,
): Promise<Line> {
  const data = controlObject(item, ['link', 'receipt', 'capture']);
  const link = controlObject(data.link, [
    'managedRequestId',
    'requestId',
    'executionDigest',
    'sellerNodeId',
  ]);
  const [capture] = readCaptures([data.capture]);
  if (
    !capture ||
    capture.batch !== null ||
    link.managedRequestId !== capture.id
  )
    return controlFail();
  const line = await direct(
    { ...pin, prices: grossPrices(rates(pin)) },
    data.receipt,
    ordinal,
    now,
    link,
  );
  if (
    verifiedCharge(pin, capture, now) !== line.approved ||
    capture.input !== line.input ||
    capture.output !== line.output ||
    (capture.cachedInputTokens ?? null) !== line.cachedInputTokens ||
    BigInt(capture.cumulative) !== line.end
  )
    controlFail();
  return { ...line, capture };
}

function merchant(
  pin: Pin,
  item: unknown,
  offset: number,
  now: number,
  ids: Set<string>,
): Line[] {
  const data = controlObject(item, ['manifest', 'invoice', 'captures']);
  const manifest = parseBatch(data.manifest);
  const { charges, bill } = readInvoice(manifest, data.invoice);
  const paid = charges.filter((row) => {
    if (row.chargedAtomic !== '0') return true;
    if (ids.has(row.requestId)) return controlFail();
    ids.add(row.requestId);
    return false;
  });
  const captures = readCaptures(data.captures);
  const deposit = captures[0]?.deposit;
  if (
    manifest.channelId !== pin.channel ||
    captures.length !== paid.length ||
    !deposit ||
    BigInt(manifest.baseAtomic) + BigInt(bill.maxAtomic) > BigInt(deposit) ||
    captures.some((row) => row.deposit !== deposit)
  )
    controlFail();
  return captures.map((row, index) => {
    const line = paid[index];
    const { input, output } = row;
    const approved = verifiedCharge(pin, row, now);
    if (
      !line ||
      row.id !== line.requestId ||
      row.batch !== bill.requestId ||
      row.cumulative !== bill.cumulativeAtomic ||
      row.approved !== line.chargedAtomic
    )
      controlFail();
    return {
      ordinal: offset + index + 1,
      id: row.id,
      input,
      output,
      cachedInputTokens: row.cachedInputTokens ?? null,
      approved,
      base: BigInt(manifest.baseAtomic),
      end: BigInt(bill.cumulativeAtomic),
      capture: row,
      timing: null,
      proof: PROOF.BATCH,
    };
  });
}

function ordered(lines: Line[], maxInFlight: number) {
  const timed = lines
    .flatMap((row) => (row.timing ? [row.timing] : []))
    .sort((a, b) => a.started - b.started);
  let active: number[] = [];
  for (const run of timed) {
    active = active.filter((end) => end > run.started);
    if (active.length >= maxInFlight) controlFail();
    active.push(run.started + run.duration);
  }
  const byBase = (a: { base: bigint }, b: { base: bigint }) =>
    a.base < b.base ? -1 : a.base === b.base ? 0 : 1;
  const sorted = lines.sort(byBase);
  if (lines.some((row) => row.parts)) {
    if (maxInFlight === 1) return controlFail();
    const parts = lines
      .flatMap((row) => row.parts ?? [{ base: row.base, end: row.end }])
      .sort(byBase);
    let next = 0n;
    for (const part of parts) {
      if (part.base !== next) return controlFail();
      next = part.end;
    }
    if (lines.some((row) => row.end > next)) return controlFail();
    return next;
  }
  let current = 0n;
  let previous: Line | undefined;
  for (const row of sorted) {
    const sameBatch =
      row.capture?.batch &&
      previous?.capture &&
      row.capture.batch === previous.capture.batch;
    if (!sameBatch && row.base !== current) controlFail();
    current += row.approved;
    if (current > row.end) controlFail();
    previous = row;
  }
  if (current !== previous?.end) controlFail();
  return current;
}

async function collect(channel: Channel, now: number, ids: Set<string>) {
  const lines: Line[] = [];
  for (const item of channel.items) {
    if (channel.source === PATH.DIRECT)
      lines.push(await direct(channel.pin, item, lines.length + 1, now));
    else if (channel.source === PATH.NATIVE)
      lines.push(await native(channel.pin, item, lines.length + 1, now));
    else lines.push(...merchant(channel.pin, item, lines.length, now, ids));
    if (lines.length > channel.expected) controlFail();
  }
  if (lines.length !== channel.expected) controlFail();
  const amount = ordered(lines, channel.maxInFlight);
  await verifyVoucher(channel, amount);
  return {
    pin: channel.pin,
    source: channel.source,
    maxInFlight: channel.maxInFlight,
    lines,
    amount,
  };
}
export type Evidence = Awaited<ReturnType<typeof collect>>;
export async function collectEvidence(channels: Channel[], now: number) {
  const all: Evidence[] = [];
  const ids = new Set<string>();
  for (const channel of channels) {
    const evidence = await collect(channel, now, ids);
    for (const line of evidence.lines) {
      if (ids.has(line.id)) controlFail();
      ids.add(line.id);
      if (line.capture && line.id !== line.capture.id) {
        if (ids.has(line.capture.id)) controlFail();
        ids.add(line.capture.id);
      }
    }
    all.push(evidence);
  }
  return all;
}
