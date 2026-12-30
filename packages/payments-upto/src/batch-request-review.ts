import {
  batchPoolChannelPaths,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import type { BuyerKeyScope } from '@gyblos/protocol/buyer-api-keys';
import type {
  PaymentSessionTerms,
  SessionSettlement,
} from '@gyblos/protocol/payment-session';

import { settledWindowBlock } from './batch-block-state';
import { inspectBatchPool } from './batch-pool';
import { confirmedDeposit } from './batch-session-deposit';
import {
  findQuestion,
  foldedQuestions,
  QUESTION,
  questionCharge,
  recordedQuestion,
  uncharged,
  type FoldedQuestion,
  type ForgottenQuestion,
  type FoundQuestion,
  type HeldQuestion,
  type NoQuestion,
} from './batch-session-questions';
import { readBatchRecord } from './batch-session-state';
import type { BatchPaths, BatchRecord } from './batch-session-types';
import { historicalSettlement } from './channel-reconcile-settlement-readers';
import { BATCH_BUYER_CHECKPOINTS } from './constants';

interface RequestReference {
  channelId: string;
  sellerNodeId: string;
  requestId: string;
  baseAtomic: string;
}
async function requestRecord(
  paths: BatchPaths,
  ref: RequestReference,
  policy: BuyerApiPolicy,
) {
  const current = await readBatchRecord(paths);
  const record =
    current?.channelId === ref.channelId
      ? current
      : current?.history?.find((entry) => entry.channelId === ref.channelId);
  return current &&
    record?.terms.buyer === policy.payer &&
    record.terms.network === policy.network &&
    record.terms.mint === policy.mint &&
    record.terms.sellerNodeId === ref.sellerNodeId
    ? {
        record,
        found: findQuestion(current, ref.requestId, [record], ref.baseAtomic),
      }
    : undefined;
}
function chargedTotals(
  record: Pick<BatchRecord, 'blocks'>,
  found: HeldQuestion | FoldedQuestion,
) {
  if (found.kind === QUESTION.FOLDED)
    return {
      accepted: true,
      charged: BigInt(found.chargedAtomic),
      base: found.point?.base,
    };
  const { request, progress } = found;
  const charged = questionCharge(record, request);
  return {
    accepted: request.accepted,
    charged,
    base: progress
      ? BigInt(progress.baseAtomic)
      : request.bill
        ? BigInt(request.bill.cumulativeAtomic) - charged
        : undefined,
  };
}
const recorded = (
  found: FoundQuestion,
): found is HeldQuestion | FoldedQuestion =>
  found.kind === QUESTION.HELD || found.kind === QUESTION.FOLDED;
export async function acceptedRequestCharge(
  paths: BatchPaths,
  ref: RequestReference,
  policy: BuyerApiPolicy,
) {
  const read = await requestRecord(paths, ref, policy);
  if (!read || read.record.settlement || !recorded(read.found))
    return undefined;
  const { record, found } = read;
  const cumulativeAtomic =
    found.kind === QUESTION.HELD
      ? found.request.bill?.cumulativeAtomic
      : found.point?.total.toString();
  if (cumulativeAtomic === undefined) return undefined;
  const { accepted, charged, base } = chargedTotals(record, found);
  if (!accepted || base !== BigInt(ref.baseAtomic)) return undefined;
  return {
    chargedAtomic: String(charged),
    cumulativeAtomic,
    depositAtomic: confirmedDeposit(record),
  };
}
function settledWindowCharge(
  record: BatchRecord,
  found: HeldQuestion | FoldedQuestion,
  settled: string,
) {
  const full = chargedTotals(record, found).charged;
  if (settled === record.cumulativeAtomic) return String(full);
  const last = settledWindowBlock(record, settled);
  if (!last) return undefined;
  return String(
    found.kind === QUESTION.HELD && found.request.requestId === last.requestId
      ? last.charged
      : full,
  );
}
export async function finalizedRequestCharge(
  paths: BatchPaths,
  rpcUrl: string,
  ref: RequestReference,
  policy: BuyerApiPolicy,
  signal?: AbortSignal,
  pool?: BatchPoolPaths,
) {
  let read = await requestRecord(paths, ref, policy);
  if (!read) return undefined;
  if (
    read.found.kind === QUESTION.NONE &&
    (read.record.pending[BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST] ===
      ref.requestId ||
      (pool && (await unrecordedKeyCharge(pool, ref)) === '0'))
  )
    return { chargeAtomic: uncharged(read.found), transaction: null };
  if (!read.record.settlement && read.record.topUps) return undefined;
  const confirmed =
    read.record.settlement ??
    (await historicalSettlement(
      {
        paths,
        rpcUrl,
        terms: read.record.terms,
      },
      ref.channelId,
      signal,
    ));
  if (!confirmed || confirmed.channelId !== ref.channelId) return undefined;
  read = await requestRecord(paths, ref, policy);
  if (!read) return undefined;
  if (read.record.maxInFlight && read.record.blocks && recorded(read.found)) {
    if (chargedTotals(read.record, read.found).base !== BigInt(ref.baseAtomic))
      return undefined;
    const chargeAtomic = settledWindowCharge(
      read.record,
      read.found,
      confirmed.chargedAtomic,
    );
    return chargeAtomic === undefined
      ? undefined
      : { chargeAtomic, transaction: confirmed.transaction };
  }
  if (
    read.record.maxInFlight &&
    confirmed.chargedAtomic !== read.record.cumulativeAtomic
  )
    return undefined;
  const settledAfter = BigInt(confirmed.chargedAtomic) - BigInt(ref.baseAtomic);
  const { transaction } = confirmed;
  if (!recorded(read.found))
    return settledAfter <= 0n ? { chargeAtomic: '0', transaction } : undefined;
  const { accepted, charged, base } = chargedTotals(read.record, read.found);
  if (read.found.kind === QUESTION.FOLDED && base === undefined)
    return undefined;
  if (base !== undefined && base !== BigInt(ref.baseAtomic)) return undefined;
  if (settledAfter > charged && (!accepted || charged === 0n)) return undefined;
  return { chargeAtomic: clamped(settledAfter, charged), transaction };
}
function clamped(settled: bigint, charged: bigint) {
  return String(settled <= 0n ? 0n : settled < charged ? settled : charged);
}

interface KeyReservation {
  requestId: string;
  executionDigest?: string;
  maxAtomic: string;
  sellerNodeId: string;
}
function attributable(record: BatchRecord, ref: KeyReservation) {
  const found = recordedQuestion(record, ref.requestId);
  if (!found) return undefined;
  let total = BigInt(record.folded?.atomic ?? '0');
  const windowed = record.maxInFlight && record.blocks;
  for (const item of Object.values(record.requests)) {
    if (
      !windowed &&
      item.requestId !== ref.requestId &&
      (!item.bill || !item.accepted)
    )
      return undefined;
    total += questionCharge(record, item);
  }
  const billed = chargedTotals(record, found).charged;
  const signed = BigInt(record.cumulativeAtomic);
  if (total !== signed && total !== signed + billed) return undefined;
  const charged = total === signed ? billed : 0n;
  if (found.kind === QUESTION.FOLDED)
    return ref.executionDigest && charged <= BigInt(ref.maxAtomic)
      ? { found, charged }
      : undefined;
  const { request, progress } = found;
  if (
    request.maxAtomic !== ref.maxAtomic ||
    (ref.executionDigest
      ? request.requestDigest !== ref.executionDigest
      : request.accepted ||
        request.bill ||
        progress?.pending ||
        progress?.accepted)
  )
    return undefined;
  return { found, charged };
}
function signedTotal(record: BatchRecord, settled: bigint) {
  if (settled === 0n) return true;
  const total = String(settled);
  for (const item of Object.values(record.requests)) {
    const blocks = record.blocks?.[item.requestId];
    if (
      item.bill?.cumulativeAtomic === total ||
      blocks?.accepted?.bill.cumulativeAtomic === total ||
      (blocks?.pending?.voucher &&
        blocks.pending.intent.bill.cumulativeAtomic === total)
    )
      return true;
  }
  for (const { cumulative } of foldedQuestions(record.folded))
    if (cumulative === settled) return true;
  return false;
}
function earlierKeyCharge(
  record: BatchRecord,
  ref: KeyReservation,
  settled: bigint,
) {
  if (
    record.maxInFlight ||
    !ref.executionDigest ||
    settled > BigInt(record.cumulativeAtomic)
  )
    return undefined;
  const target = attributable(record, ref);
  if (!target) return undefined;
  const { base, charged } = chargedTotals(record, target.found);
  if (base === undefined || base < 0n || !signedTotal(record, settled))
    return undefined;
  return clamped(settled - base, charged);
}
async function keyRecord(
  paths: BatchPaths,
  ref: KeyReservation,
  scope: BuyerKeyScope,
  buyerNodeId: string,
) {
  const record = await readBatchRecord(paths);
  return record?.channelId &&
    record.terms.buyer === scope.payer &&
    record.terms.network === scope.network &&
    record.terms.mint === scope.mint &&
    record.terms.buyerNodeId === buyerNodeId &&
    record.terms.sellerNodeId === ref.sellerNodeId
    ? record
    : undefined;
}
export async function acceptedKeyCharge(
  paths: BatchPaths,
  ref: KeyReservation,
  scope: BuyerKeyScope,
  buyerNodeId: string,
) {
  const record = await keyRecord(paths, ref, scope, buyerNodeId);
  if (!record || record.settlement) return undefined;
  const target = attributable(record, ref);
  return target && chargedTotals(record, target.found).accepted
    ? { approvedAtomic: String(target.charged) }
    : undefined;
}
export async function finalizedKeyCharge(
  paths: BatchPaths,
  ref: KeyReservation,
  scope: BuyerKeyScope,
  buyerNodeId: string,
  observe: (
    terms: PaymentSessionTerms,
    channelId: string,
  ) => Promise<SessionSettlement | undefined>,
) {
  const read = async () => {
    const record = await keyRecord(paths, ref, scope, buyerNodeId);
    if (
      !record ||
      record.history?.some((entry) => recordedQuestion(entry, ref.requestId)) ||
      attributable(record, ref) === undefined
    )
      return undefined;
    return record;
  };
  const initial = await read();
  if (!initial || (!initial.settlement && initial.topUps)) return undefined;
  const settlement =
    initial.settlement ?? (await observe(initial.terms, initial.channelId));
  if (!settlement || settlement.channelId !== initial.channelId)
    return undefined;
  const current = await read();
  if (!current || current.channelId !== initial.channelId) return undefined;
  const target = attributable(current, ref);
  if (!target) return undefined;
  if (current.maxInFlight && current.blocks)
    return settledWindowCharge(current, target.found, settlement.chargedAtomic);
  if (settlement.chargedAtomic !== current.cumulativeAtomic)
    return earlierKeyCharge(current, ref, BigInt(settlement.chargedAtomic));
  return String(target.charged);
}
export async function declinedKeyCharge(
  paths: BatchPaths,
  ref: KeyReservation,
  scope: BuyerKeyScope,
  buyerNodeId: string,
) {
  const record = await keyRecord(paths, ref, scope, buyerNodeId);
  if (!record) return undefined;
  if (record.maxInFlight && record.blocks) {
    if (
      !ref.executionDigest ||
      record.releasedRequests?.[ref.requestId] !== ref.executionDigest
    )
      return undefined;
  } else if (
    record.pending[BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST] !== ref.requestId
  )
    return undefined;
  const found = findQuestion(record, ref.requestId, [record]);
  return found.kind === QUESTION.NONE ? uncharged(found) : undefined;
}

export async function unrecordedKeyCharge(
  pool: BatchPoolPaths,
  {
    requestId,
    sellerNodeId,
    executionDigest,
  }: Pick<KeyReservation, 'requestId' | 'sellerNodeId' | 'executionDigest'>,
) {
  const rows = await inspectBatchPool(pool);
  if (rows.some((row) => row.requestId === requestId)) return undefined;
  let unrecorded: NoQuestion | ForgottenQuestion = { kind: QUESTION.NONE };
  for (const paths of [
    batchPoolChannelPaths(pool, sellerNodeId),
    pool.legacy,
  ]) {
    const record = await readBatchRecord(paths);
    if (!record) continue;
    if (
      executionDigest &&
      [record, ...(record.history ?? [])].some((entry) => {
        const digest = entry.releasedRequests?.[requestId];
        return digest && digest !== executionDigest;
      })
    )
      return undefined;
    const found = findQuestion(record, requestId);
    if (recorded(found)) return undefined;
    if (found.kind === QUESTION.UNKNOWN) unrecorded = found;
  }
  return unrecorded.kind === QUESTION.NONE ? uncharged(unrecorded) : unrecorded;
}
