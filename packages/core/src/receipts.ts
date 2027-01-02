// Constructs signed usage attestations from supplied evidence; payment authorization is not chain settlement.
import {
  CONTROL_CODES,
  CONTROL_METERING_MODES,
  OFFER_PRICING_KINDS,
  RECEIPT,
  RECEIPT_VERDICTS,
} from '@gyblos/protocol/constants';
import {
  controlFail,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  parseBuyerReceipt,
  parseSellerReceipt,
  receiptEnvelopeVersion,
  receiptMember,
  sellerReceiptDigest,
  signBuyerReceipt,
  signSellerReceipt,
  verifyReceipt,
  type AnySellerReceipt,
  type BuyerReceiptV1,
  type ReceiptV1,
  type SellerReceiptV1,
} from '@gyblos/protocol/receipt';
import {
  parseBuyerReceiptV2,
  parseSellerReceiptV2,
  RECEIPT_V2,
  sellerReceiptDigestV2,
  signBuyerReceiptV2,
  signSellerReceiptV2,
  verifyReceiptV2,
  type BuyerReceiptV2,
  type ReceiptV2,
  type SellerReceiptV2,
} from '@gyblos/protocol/receipt-v2';
import {
  parseBuyerReceiptV3,
  parseSellerReceiptV3,
  RECEIPT_V3,
  sellerReceiptDigestV3,
  signBuyerReceiptV3,
  signSellerReceiptV3,
  verifyReceiptV3,
  type BuyerReceiptV3,
  type ReceiptV3,
  type SellerReceiptV3,
} from '@gyblos/protocol/receipt-v3';
import type { Signer } from '@gyblos/protocol/signing';

import { observedDisputes } from './receipt-evidence';
import { receiptContext, sameReceiptContext } from './receipts-context';
import { matchPaidReceipt, receiptPayment } from './receipts-payment';

export type {
  FreeBuyerReceiptInput,
  FreeSellerReceiptInput,
  PaidBuyerReceiptInput,
  PaidReceiptPayment,
  PaidSellerReceiptInput,
  ReceiptExecutionContext,
} from './receipts-types';

function sellerFields(value: unknown) {
  return controlObject(value, [
    'requestId',
    'requestDigest',
    'sellerNodeId',
    'buyerNodeId',
    'owner',
    'selection',
    'reasoning',
    'streaming',
    'engineKind',
    'metering',
    'usage',
    'sizes',
    'timing',
    'outcome',
    'code',
    'reason',
    'finishReason',
  ]);
}
export function buildFreeSellerReceipt(value: unknown): SellerReceiptV1 {
  return parseSellerReceipt({
    ...sellerFields(value),
    version: RECEIPT.version,
    pricing: { kind: OFFER_PRICING_KINDS.FREE },
    amountAtomic: '0',
    feeAtomic: '0',
  });
}
export async function createFreeSellerReceipt(
  value: unknown,
  signer: Signer,
): Promise<ReceiptV1> {
  const record = buildFreeSellerReceipt(value);
  return { seller: await signSellerReceipt(record, signer) };
}
function observationSnapshot(
  context: ReturnType<typeof receiptContext>,
  observed: unknown,
): BuyerReceiptV1 {
  // Parse observations now, before yielding; replace this valid digest with the seller signing digest below.
  return parseBuyerReceipt({
    version: RECEIPT.version,
    requestId: context.requestId,
    sellerReceiptDigest: context.requestDigest,
    sellerNodeId: context.sellerNodeId,
    buyerNodeId: context.buyerNodeId,
    observed,
    verdict: RECEIPT_VERDICTS.AGREED,
    disputed: [],
  });
}
function buyerFields(value: unknown, paid: boolean) {
  const cached =
    !!value &&
    typeof value === 'object' &&
    Object.hasOwn(value, 'cachedInputTokens');
  const input = controlObject(value, [
    'seller',
    'context',
    'observed',
    ...(paid ? ['payment', 'metering'] : []),
    ...(cached ? ['cachedInputTokens'] : []),
  ]);
  const cachedInputTokens = cached
    ? controlInteger(input.cachedInputTokens)
    : undefined;
  return { input, cachedInputTokens };
}
async function prepareFreeBuyerReceipt(value: unknown) {
  const { input, cachedInputTokens } = buyerFields(value, false);
  const context = receiptContext(input.context);
  const snapshot = observationSnapshot(context, input.observed);
  if (receiptEnvelopeVersion({ seller: input.seller }) !== RECEIPT.version)
    return controlFail(CONTROL_CODES.POLICY);
  const { seller } = await verifyReceipt({ seller: input.seller });
  const record = seller.record;
  if (
    record.pricing.kind !== OFFER_PRICING_KINDS.FREE ||
    record.usage.cachedInputTokens !== cachedInputTokens ||
    !sameReceiptContext(context, receiptContextFromRecord(record))
  )
    return controlFail(CONTROL_CODES.POLICY);
  const disputed = observedDisputes(record, snapshot.observed);
  const buyer = parseBuyerReceipt({
    ...snapshot,
    sellerReceiptDigest: await sellerReceiptDigest(record),
    verdict: disputed.length
      ? RECEIPT_VERDICTS.DISPUTED
      : RECEIPT_VERDICTS.AGREED,
    disputed,
  });
  return { seller, buyer };
}
async function preparePaidBuyerReceipt(value: unknown) {
  const { input, cachedInputTokens } = buyerFields(value, true);
  const payment = receiptPayment(input.payment);
  // The metering the buyer's quote named: a seller cannot relabel a declared sale as recounted.
  const metering = receiptMember(input.metering, CONTROL_METERING_MODES);
  const context = receiptContext(input.context);
  const snapshot = observationSnapshot(context, input.observed);
  const validate = (record: SellerReceiptV2 | SellerReceiptV3) => {
    if (
      !sameReceiptContext(context, receiptContextFromRecord(record)) ||
      record.metering !== metering ||
      record.usage.cachedInputTokens !== cachedInputTokens
    )
      return controlFail(CONTROL_CODES.POLICY);
    matchPaidReceipt(record, payment);
    const disputed = observedDisputes(record, snapshot.observed);
    if (
      snapshot.observed.inputTokens === null ||
      snapshot.observed.outputTokens === null ||
      disputed.length
    )
      return controlFail(CONTROL_CODES.POLICY);
  };
  if ('gaps' in payment.channel) {
    const { seller } = await verifyReceiptV3({ seller: input.seller });
    validate(seller.record);
    const buyer = parseBuyerReceiptV3({
      ...snapshot,
      version: RECEIPT_V3.version,
      sellerReceiptDigest: await sellerReceiptDigestV3(seller.record),
    });
    return { version: RECEIPT_V3.version, seller, buyer };
  }
  const { seller } = await verifyReceiptV2({ seller: input.seller });
  validate(seller.record);
  const buyer = parseBuyerReceiptV2({
    ...snapshot,
    version: RECEIPT_V2.version,
    sellerReceiptDigest: await sellerReceiptDigestV2(seller.record),
  });
  return { version: RECEIPT_V2.version, seller, buyer };
}
function receiptContextFromRecord(record: AnySellerReceipt) {
  return {
    requestId: record.requestId,
    requestDigest: record.requestDigest,
    sellerNodeId: record.sellerNodeId,
    buyerNodeId: record.buyerNodeId,
    owner: record.owner,
    selection: record.selection,
    reasoning: record.reasoning,
    streaming: record.streaming,
  };
}
export async function buildFreeBuyerReceipt(
  value: unknown,
): Promise<BuyerReceiptV1> {
  return (await prepareFreeBuyerReceipt(value)).buyer;
}
export async function createFreeBuyerReceipt(
  value: unknown,
  signer: Signer,
): Promise<ReceiptV1> {
  const prepared = await prepareFreeBuyerReceipt(value);
  return {
    seller: prepared.seller,
    buyer: await signBuyerReceipt(prepared.buyer, signer),
  };
}
export function receiptTextSizes(
  input: string,
  output: string,
): SellerReceiptV1['sizes'] {
  const encoder = new TextEncoder();
  return {
    inputBytes: encoder.encode(input).length,
    outputBytes: encoder.encode(output).length,
    inputChars: Array.from(input).length,
    outputChars: Array.from(output).length,
  };
}

export function buildPaidSellerReceipt(
  value: unknown,
): SellerReceiptV2 | SellerReceiptV3 {
  const input = controlObject(value, ['record', 'payment']);
  const payment = receiptPayment(input.payment);
  const evidence = { ...sellerFields(input.record), ...payment };
  const record =
    'gaps' in payment.channel
      ? parseSellerReceiptV3({ ...evidence, version: RECEIPT_V3.version })
      : parseSellerReceiptV2({ ...evidence, version: RECEIPT_V2.version });
  matchPaidReceipt(record, payment);
  return record;
}
export async function createPaidSellerReceipt(
  value: unknown,
  signer: Signer,
): Promise<ReceiptV2 | ReceiptV3> {
  const record = buildPaidSellerReceipt(value);
  return record.version === RECEIPT_V3.version
    ? { seller: await signSellerReceiptV3(record, signer) }
    : { seller: await signSellerReceiptV2(record, signer) };
}
export async function buildPaidBuyerReceipt(
  value: unknown,
): Promise<BuyerReceiptV2 | BuyerReceiptV3> {
  return (await preparePaidBuyerReceipt(value)).buyer;
}
export async function createPaidBuyerReceipt(
  value: unknown,
  signer: Signer,
): Promise<ReceiptV2 | ReceiptV3> {
  const prepared = await preparePaidBuyerReceipt(value);
  if (prepared.version === RECEIPT_V3.version)
    return {
      seller: prepared.seller,
      buyer: await signBuyerReceiptV3(prepared.buyer, signer),
    };
  return {
    seller: prepared.seller,
    buyer: await signBuyerReceiptV2(prepared.buyer, signer),
  };
}
