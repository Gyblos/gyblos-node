import { createHash } from 'node:crypto';

import { signingBytes } from '@gyblos/protocol';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';
import {
  controlAddress,
  controlArray,
  controlAtomic,
  controlHex,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SessionBill,
  type SessionRequest,
  type SessionSnapshot,
  type SessionVoucher,
} from '@gyblos/protocol/payment-session';

import { uuid } from '../wire';
import { MERCHANT_BATCH } from './batch-constants';

export interface BatchLine {
  requestId: string;
  requestDigest: string;
  maxAtomic: string;
}
export interface BatchCharge {
  requestId: string;
  chargedAtomic: string;
}
export interface BatchManifest {
  channelId: string;
  baseAtomic: string;
  lines: BatchLine[];
}
export interface BatchInvoice {
  charges: BatchCharge[];
  bill: SessionBill;
}
export interface BatchApproval extends BatchInvoice {
  voucher: SessionVoucher;
}
export interface BatchAck extends SessionSnapshot {
  requestId: string;
}

function ordered(
  left: Pick<BatchLine, 'requestId'>,
  right: Pick<BatchLine, 'requestId'>,
) {
  if (left.requestId === right.requestId) return 0;
  return left.requestId < right.requestId ? -1 : 1;
}
function lineFor(value: unknown): BatchLine {
  const row = controlObject(value, ['requestId', 'requestDigest', 'maxAtomic']);
  const maxAtomic = controlAtomic(row.maxAtomic);
  if (!uuid(row.requestId) || maxAtomic === '0') return sessionFail();
  return {
    requestId: row.requestId,
    requestDigest: controlHex(row.requestDigest, PAYMENT_SESSION.digestBytes),
    maxAtomic,
  };
}
function ceiling(lines: BatchLine[]) {
  return lines.reduce((sum, line) => sum + BigInt(line.maxAtomic), 0n);
}
export function parseBatch(value: unknown): BatchManifest {
  const row = controlObject(value, ['channelId', 'baseAtomic', 'lines']);
  const lines = controlArray(row.lines, MERCHANT_BATCH.maxLines)
    .map(lineFor)
    .sort(ordered);
  const baseAtomic = controlAtomic(row.baseAtomic);
  const channelId = controlAddress(row.channelId);
  if (
    !lines.length ||
    new Set(lines.map((line) => line.requestId)).size !== lines.length
  )
    return sessionFail(SESSION_CODES.BINDING);
  if (
    BigInt(baseAtomic) + ceiling(lines) >
    BigInt(PUBLIC_RECORD_LIMITS.maxAtomic)
  )
    return sessionFail(SESSION_CODES.LIMIT);
  return { channelId, baseAtomic, lines };
}
export function makeBatch(
  snapshot: SessionSnapshot,
  lines: readonly BatchLine[],
): BatchManifest {
  if (snapshot.state !== SESSION_STATES.OPEN)
    return sessionFail(SESSION_CODES.CLOSED);
  if (snapshot.reservedAtomic !== '0') return sessionFail(SESSION_CODES.BUSY);
  return parseBatch({
    channelId: snapshot.channelId,
    baseAtomic: snapshot.cumulativeAtomic,
    lines,
  });
}
export function batchRequest(manifest: BatchManifest): SessionRequest {
  const parsed = parseBatch(manifest);
  const requestDigest = createHash('sha256')
    .update(signingBytes(MERCHANT_BATCH.domain, parsed))
    .digest('hex');
  const characters =
    PAYMENT_SESSION.requestIdBytes * PUBLIC_RECORD_LIMITS.hexCharactersPerByte;
  return {
    requestId: requestDigest.slice(0, characters),
    requestDigest,
    maxAtomic: String(ceiling(parsed.lines)),
  };
}

export function unsentLines({ lines }: BatchManifest) {
  return lines.map(({ requestId }) => ({
    requestId,
    input: 0,
    output: 0,
    chargedAtomic: '0',
    unsent: true,
  }));
}
function chargeFor(value: unknown): BatchCharge {
  const row = controlObject(value, ['requestId', 'chargedAtomic']);
  if (!uuid(row.requestId)) return sessionFail();
  return {
    requestId: row.requestId,
    chargedAtomic: controlAtomic(row.chargedAtomic),
  };
}
export function verifiedInvoice(
  manifest: BatchManifest,
  value: unknown,
): BatchInvoice {
  const charges = controlArray(value, MERCHANT_BATCH.maxLines)
    .map(chargeFor)
    .sort(ordered);
  const { lines, baseAtomic } = manifest;
  if (lines.length !== charges.length)
    return sessionFail(SESSION_CODES.BINDING);
  let total = 0n;
  for (const [index, charge] of charges.entries()) {
    const line = lines[index];
    if (!line || line.requestId !== charge.requestId)
      return sessionFail(SESSION_CODES.BINDING);
    const amount = BigInt(charge.chargedAtomic);
    if (amount > BigInt(line.maxAtomic))
      return sessionFail(SESSION_CODES.LIMIT);
    total += amount;
  }
  const bill = {
    ...batchRequest(manifest),
    chargedAtomic: String(total),
    cumulativeAtomic: String(BigInt(baseAtomic) + total),
  };
  return { charges, bill };
}
export function matchBill(value: unknown, expected: SessionBill) {
  const bill = controlObject(value, Object.keys(expected));
  for (const [key, field] of Object.entries(expected))
    if (bill[key] !== field) return sessionFail(SESSION_CODES.UNVERIFIED);
}
export function readInvoice(
  manifest: BatchManifest,
  value: unknown,
): BatchInvoice {
  const row = controlObject(value, ['charges', 'bill']);
  const invoice = verifiedInvoice(manifest, row.charges);
  matchBill(row.bill, invoice.bill);
  return invoice;
}
