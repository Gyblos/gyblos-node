import { canonicalJson } from '@gyblos/protocol';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { controlObject } from '@gyblos/protocol/control-validation';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SessionBill,
  type SessionBuyer,
  type SessionSeller,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';

import {
  batchRequest,
  matchBill,
  parseBatch,
  readInvoice,
  verifiedInvoice,
  type BatchAck,
  type BatchApproval,
  type BatchCharge,
  type BatchInvoice,
  type BatchManifest,
} from './batch-manifest';

function checkChannel(
  snapshot: SessionSnapshot,
  manifest: BatchManifest,
  approved?: string,
) {
  if (snapshot.state !== SESSION_STATES.OPEN)
    return sessionFail(SESSION_CODES.CLOSED);
  if (
    snapshot.channelId !== manifest.channelId ||
    (snapshot.cumulativeAtomic !== manifest.baseAtomic &&
      snapshot.cumulativeAtomic !== approved)
  )
    return sessionFail(SESSION_CODES.BINDING);
}
function reservation(snapshot: SessionSnapshot, manifest: BatchManifest) {
  const parsed = parseBatch(manifest);
  checkChannel(snapshot, parsed);
  if (snapshot.reservedAtomic !== '0') return sessionFail(SESSION_CODES.BUSY);
  return batchRequest(parsed);
}
export async function beginBatch(buyer: SessionBuyer, manifest: BatchManifest) {
  await buyer.begin(reservation(buyer.snapshot(), manifest));
}
export async function reserveBatch(
  seller: SessionSeller,
  manifest: BatchManifest,
  peer: string,
) {
  await seller.reserve(reservation(seller.snapshot(), manifest), peer);
}

interface RecoverableSeller extends SessionSeller {
  recoverBill?(requestId: string): Promise<SessionBill | undefined>;
}
export async function finishBatch(
  seller: RecoverableSeller,
  manifest: BatchManifest,
  charges: readonly BatchCharge[],
): Promise<BatchInvoice> {
  const parsed = parseBatch(manifest);
  checkChannel(seller.snapshot(), parsed);
  const invoice = verifiedInvoice(parsed, charges);
  const { requestId, chargedAtomic } = invoice.bill;
  const saved = await seller.recoverBill?.(requestId);
  const issued = saved ?? (await seller.finish(requestId, chargedAtomic));
  matchBill(issued, invoice.bill);
  return invoice;
}

function matchLines(invoice: BatchInvoice, expected: BatchInvoice) {
  if (canonicalJson(invoice) !== canonicalJson(expected))
    return sessionFail(SESSION_CODES.UNVERIFIED);
}
function readApproval(manifest: BatchManifest, value: unknown): BatchApproval {
  const row = controlObject(value, ['charges', 'bill', 'voucher']);
  const { charges, bill } = readInvoice(manifest, {
    charges: row.charges,
    bill: row.bill,
  });
  const request = parseBatchChannelRequest({
    version: BATCH_CHANNEL.version,
    method: BATCH_METHODS.APPROVE,
    requestId: bill.requestId,
    params: { bill, voucher: row.voucher },
  });
  if (
    request.method !== BATCH_METHODS.APPROVE ||
    request.params.voucher.channelId !== manifest.channelId
  )
    return sessionFail(SESSION_CODES.BINDING);
  return { charges, bill, voucher: request.params.voucher };
}
export async function approveBatch(
  buyer: SessionBuyer,
  manifest: BatchManifest,
  verifiedCharges: readonly BatchCharge[],
  invoice: unknown,
): Promise<BatchApproval> {
  const parsed = parseBatch(manifest);
  const expected = verifiedInvoice(parsed, verifiedCharges);
  matchLines(readInvoice(parsed, invoice), expected);
  checkChannel(buyer.snapshot(), parsed, expected.bill.cumulativeAtomic);
  const voucher = await buyer.approve(
    expected.bill,
    expected.bill.chargedAtomic,
  );
  return readApproval(parsed, { ...expected, voucher });
}

function acknowledged(
  snapshot: SessionSnapshot,
  manifest: BatchManifest,
  bill: SessionBill,
): BatchAck {
  checkChannel(snapshot, manifest, bill.cumulativeAtomic);
  if (
    snapshot.reservedAtomic !== '0' ||
    snapshot.cumulativeAtomic !== bill.cumulativeAtomic
  )
    return sessionFail(SESSION_CODES.BINDING);
  return { ...snapshot, requestId: bill.requestId };
}
export async function acceptBatch(
  seller: SessionSeller,
  manifest: BatchManifest,
  localInvoice: BatchInvoice,
  approval: unknown,
  peer: string,
): Promise<BatchAck> {
  const parsed = parseBatch(manifest);
  const { bill, charges, voucher } = readApproval(parsed, approval);
  matchLines({ bill, charges }, readInvoice(parsed, localInvoice));
  checkChannel(seller.snapshot(), parsed, bill.cumulativeAtomic);
  await seller.accept(bill, voucher, peer);
  return acknowledged(seller.snapshot(), parsed, bill);
}
export async function acknowledgeBatch(
  buyer: SessionBuyer,
  manifest: BatchManifest,
  approval: BatchApproval,
  ack: unknown,
) {
  const parsed = parseBatch(manifest);
  const { bill } = readApproval(parsed, approval);
  const expected = acknowledged(buyer.snapshot(), parsed, bill);
  const snapshot = controlObject(ack, Object.keys(expected));
  for (const [field, value] of Object.entries(expected)) {
    if (snapshot[field] !== value) return sessionFail(SESSION_CODES.BINDING);
  }
  await buyer.acknowledge(bill.requestId);
}
