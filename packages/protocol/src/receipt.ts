// Signs and verifies independent node attestations and their cross-binding; no expiry clock or collection.
import { CONTROL_CODES, CONTROL_LIMITS, RECEIPT } from './constants';
import {
  controlFail,
  controlHex,
  controlObject,
  controlVerify,
} from './control-validation';
import { bytesHex, hexBytes } from './public-validation';
import { parseBuyerReceipt, parseSellerReceipt } from './receipt-parser';
import type {
  BuyerReceiptV1,
  ReceiptV1,
  SellerReceiptV1,
  SignedReceipt,
} from './receipt-types';
import { sellerReceiptDigestV2, verifyReceiptV2 } from './receipt-v2';
import type {
  BuyerReceiptV2,
  ReceiptV2,
  SellerReceiptV2,
} from './receipt-v2-types';
import { RECEIPT_V2 } from './receipt-v2/constants';
import {
  RECEIPT_V3,
  sellerReceiptDigestV3,
  verifyReceiptV3,
  type BuyerReceiptV3,
  type ReceiptV3,
  type SellerReceiptV3,
} from './receipt-v3';
import { sign, signingBytes, type Signer } from './signing';

export type * from './receipt-types';
export {
  parseBuyerReceipt,
  parseSellerReceipt,
  receiptMember,
} from './receipt-parser';
export async function sellerReceiptDigest(
  value: SellerReceiptV1,
): Promise<string> {
  const record = parseSellerReceipt(value);
  return bytesHex(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        signingBytes(RECEIPT.sellerDomain, record),
      ),
    ),
  );
}
async function signReceipt<T>(
  record: T,
  nodeId: string,
  domain: string,
  signer: Signer,
): Promise<SignedReceipt<T>> {
  const signature = Uint8Array.from(await sign(domain, record, signer));
  if (
    signature.length !== CONTROL_LIMITS.signatureBytes ||
    !(await controlVerify(domain, record, hexBytes(nodeId), signature))
  )
    return controlFail(CONTROL_CODES.SIGNATURE);
  return { record, signature: bytesHex(signature) };
}
export function signSellerReceipt(
  value: SellerReceiptV1,
  signer: Signer,
): Promise<SignedReceipt<SellerReceiptV1>> {
  const record = parseSellerReceipt(value);
  return signReceipt(record, record.sellerNodeId, RECEIPT.sellerDomain, signer);
}
export function signBuyerReceipt(
  value: BuyerReceiptV1,
  signer: Signer,
): Promise<SignedReceipt<BuyerReceiptV1>> {
  const record = parseBuyerReceipt(value);
  return signReceipt(record, record.buyerNodeId, RECEIPT.buyerDomain, signer);
}
async function verifySigned<
  T extends { sellerNodeId: string; buyerNodeId: string },
>(
  value: unknown,
  parse: (value: unknown) => T,
  domain: string,
  seller: boolean,
): Promise<SignedReceipt<T>> {
  const input = controlObject(value, ['record', 'signature']);
  const record = parse(input.record);
  const signature = controlHex(input.signature, CONTROL_LIMITS.signatureBytes);
  if (
    !(await controlVerify(
      domain,
      record,
      hexBytes(seller ? record.sellerNodeId : record.buyerNodeId),
      hexBytes(signature),
    ))
  )
    return controlFail(CONTROL_CODES.SIGNATURE);
  return { record, signature };
}
export async function verifyReceipt(value: unknown): Promise<ReceiptV1> {
  const hasBuyer =
    !!value && typeof value === 'object' && Object.hasOwn(value, 'buyer');
  const input = controlObject(value, [
    'seller',
    ...(hasBuyer ? ['buyer'] : []),
  ]);
  const seller = await verifySigned(
    input.seller,
    parseSellerReceipt,
    RECEIPT.sellerDomain,
    true,
  );
  if (!hasBuyer) return { seller };
  const buyer = await verifySigned(
    input.buyer,
    parseBuyerReceipt,
    RECEIPT.buyerDomain,
    false,
  );
  if (
    buyer.record.requestId !== seller.record.requestId ||
    buyer.record.sellerNodeId !== seller.record.sellerNodeId ||
    buyer.record.buyerNodeId !== seller.record.buyerNodeId ||
    buyer.record.sellerReceiptDigest !==
      (await sellerReceiptDigest(seller.record))
  )
    return controlFail(CONTROL_CODES.POLICY);
  return { seller, buyer };
}

export type AnyReceipt = ReceiptV1 | ReceiptV2 | ReceiptV3;
export type AnySellerReceipt =
  SellerReceiptV1 | SellerReceiptV2 | SellerReceiptV3;
export type ConfirmedReceipt =
  | (ReceiptV1 & { buyer: SignedReceipt<BuyerReceiptV1> })
  | (ReceiptV2 & { buyer: SignedReceipt<BuyerReceiptV2> })
  | (ReceiptV3 & { buyer: SignedReceipt<BuyerReceiptV3> });

export function recordVersion(value: unknown) {
  if (!value || typeof value !== 'object') return controlFail();
  return controlObject(value, Object.keys(value)).version;
}

export function receiptEnvelopeVersion(
  value: unknown,
): AnySellerReceipt['version'] {
  if (!value || typeof value !== 'object') return controlFail();
  const input = controlObject(value, [
    'seller',
    ...(Object.hasOwn(value, 'buyer') ? ['buyer'] : []),
  ]);
  const seller = controlObject(input.seller, ['record', 'signature']);
  const version = recordVersion(seller.record);
  if (
    version !== RECEIPT.version &&
    version !== RECEIPT_V2.version &&
    version !== RECEIPT_V3.version
  )
    return controlFail(CONTROL_CODES.POLICY);
  return version;
}

export function verifyReceiptByVersion(value: unknown): Promise<AnyReceipt> {
  if (!value || typeof value !== 'object') return Promise.reject(controlFail());
  const input = controlObject(value, [
    'seller',
    ...(Object.hasOwn(value, 'buyer') ? ['buyer'] : []),
  ]);
  const seller = controlObject(input.seller, ['record', 'signature']);
  const version = recordVersion(seller.record);
  if (version === RECEIPT_V3.version) return verifyReceiptV3(value);
  return version === RECEIPT_V2.version
    ? verifyReceiptV2(value)
    : verifyReceipt(value);
}

export function sellerReceiptDigestByVersion(
  record: AnySellerReceipt,
): Promise<string> {
  if (record.version === RECEIPT_V3.version)
    return sellerReceiptDigestV3(record);
  return record.version === RECEIPT_V2.version
    ? sellerReceiptDigestV2(record)
    : sellerReceiptDigest(record);
}

function isReceiptV3(receipt: AnyReceipt): receipt is ReceiptV3 {
  return receipt.seller.record.version === RECEIPT_V3.version;
}
function isReceiptV2(receipt: AnyReceipt): receipt is ReceiptV2 {
  return receipt.seller.record.version === RECEIPT_V2.version;
}
export function confirmedReceipt(
  receipt: AnyReceipt,
): ConfirmedReceipt | undefined {
  if (isReceiptV3(receipt)) {
    const { seller, buyer } = receipt;
    return buyer ? { seller, buyer } : undefined;
  }
  if (isReceiptV2(receipt)) {
    const { seller, buyer } = receipt;
    return buyer ? { seller, buyer } : undefined;
  }
  const { seller, buyer } = receipt;
  return buyer ? { seller, buyer } : undefined;
}
