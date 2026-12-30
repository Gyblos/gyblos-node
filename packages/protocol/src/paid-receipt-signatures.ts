import { CONTROL_CODES, CONTROL_LIMITS } from './constants';
import {
  controlFail,
  controlHex,
  controlObject,
  controlVerify,
} from './control-validation';
import { bytesHex, hexBytes } from './public-validation';
import type {
  BuyerReceiptV1,
  SellerReceiptV1,
  SignedReceipt,
} from './receipt-types';
import { sign, signingBytes, type Signer } from './signing';

async function signedRecord<T>(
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
function parseSigned<T>(value: unknown, parse: (record: unknown) => T) {
  const input = controlObject(value, ['record', 'signature']);
  return {
    record: parse(input.record),
    signature: controlHex(input.signature, CONTROL_LIMITS.signatureBytes),
  };
}
async function verifySigned<T>(
  value: SignedReceipt<T>,
  nodeId: string,
  domain: string,
) {
  if (
    !(await controlVerify(
      domain,
      value.record,
      hexBytes(nodeId),
      hexBytes(value.signature),
    ))
  )
    return controlFail(CONTROL_CODES.SIGNATURE);
}

export function paidReceiptSignatures<
  S extends Omit<SellerReceiptV1, 'version'>,
  B extends Omit<BuyerReceiptV1, 'version'>,
>(
  domains: { sellerDomain: string; buyerDomain: string },
  parseSeller: (value: unknown) => S,
  parseBuyer: (value: unknown) => B,
) {
  async function digest(value: S): Promise<string> {
    return bytesHex(
      new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          signingBytes(domains.sellerDomain, parseSeller(value)),
        ),
      ),
    );
  }
  function signSeller(value: S, signer: Signer) {
    const record = parseSeller(value);
    return signedRecord(
      record,
      record.sellerNodeId,
      domains.sellerDomain,
      signer,
    );
  }
  function signBuyer(value: B, signer: Signer) {
    const record = parseBuyer(value);
    return signedRecord(
      record,
      record.buyerNodeId,
      domains.buyerDomain,
      signer,
    );
  }
  async function verify(
    value: unknown,
  ): Promise<{ seller: SignedReceipt<S>; buyer?: SignedReceipt<B> }> {
    const hasBuyer =
      !!value && typeof value === 'object' && Object.hasOwn(value, 'buyer');
    const input = controlObject(value, [
      'seller',
      ...(hasBuyer ? ['buyer'] : []),
    ]);
    const seller = parseSigned(input.seller, parseSeller);
    const buyer = hasBuyer ? parseSigned(input.buyer, parseBuyer) : undefined;
    await verifySigned(
      seller,
      seller.record.sellerNodeId,
      domains.sellerDomain,
    );
    if (!buyer) return { seller };
    await verifySigned(buyer, buyer.record.buyerNodeId, domains.buyerDomain);
    if (
      buyer.record.requestId !== seller.record.requestId ||
      buyer.record.sellerNodeId !== seller.record.sellerNodeId ||
      buyer.record.buyerNodeId !== seller.record.buyerNodeId ||
      buyer.record.sellerReceiptDigest !== (await digest(seller.record))
    )
      return controlFail(CONTROL_CODES.POLICY);
    return { seller, buyer };
  }

  return { digest, signSeller, signBuyer, verify };
}
