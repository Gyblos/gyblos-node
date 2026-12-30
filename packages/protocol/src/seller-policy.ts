import { canonicalJson } from './canonical';
import {
  PUBLIC_RECORD_KINDS,
  PUBLIC_RECORD_LIMITS,
  SELLER_POLICY,
} from './constants';
import type { SignedPublicV2 } from './control-types';
import {
  controlArray,
  controlFail,
  controlHex,
  controlInteger,
  controlObject,
} from './control-validation';
import { bytesHex, hexBytes } from './public-validation';
import { sign, verify, type Signer } from './signing';

function parsePolicy(value: unknown, count: number) {
  const keys = ['maxConcurrentRequests', 'offers'];
  const row = controlObject(value, keys);
  const maxConcurrentRequests = controlInteger(row.maxConcurrentRequests, 1);
  const offers = controlArray(row.offers, count).map((item) => {
    const offer = controlObject(item, [
      'maxConcurrentRequests',
      'acceptsGyblosCredits',
    ]);
    if (typeof offer.acceptsGyblosCredits !== 'boolean') return controlFail();
    return {
      maxConcurrentRequests: controlInteger(
        offer.maxConcurrentRequests,
        1,
        maxConcurrentRequests,
      ),
      acceptsGyblosCredits: offer.acceptsGyblosCredits,
    };
  });
  if (offers.length !== count) return controlFail();
  return { maxConcurrentRequests, offers };
}

export type SellerPolicy = ReturnType<typeof parsePolicy>;

export async function sellerPolicyProof(
  catalog: SignedPublicV2,
  value: SellerPolicy,
  signer: Signer,
) {
  if (catalog.record.kind !== PUBLIC_RECORD_KINDS.CATALOG) return undefined;
  const policy = parsePolicy(value, catalog.record.models.length);
  const signature = await sign(
    SELLER_POLICY.domain,
    { catalogSignature: catalog.signature, policy },
    signer,
  );
  if (signature.length !== PUBLIC_RECORD_LIMITS.signatureBytes)
    return undefined;
  return bytesHex(signature) + ':' + canonicalJson(policy);
}

export async function verifiedSellerPolicy(
  catalog: SignedPublicV2,
  proof: unknown,
): Promise<SellerPolicy | undefined> {
  if (
    catalog.record.kind !== PUBLIC_RECORD_KINDS.CATALOG ||
    typeof proof !== 'string' ||
    proof.length > SELLER_POLICY.maxCharacters
  )
    return undefined;
  try {
    const separator = proof.indexOf(':');
    const signature = controlHex(
      proof.slice(0, separator),
      PUBLIC_RECORD_LIMITS.signatureBytes,
    );
    const text = proof.slice(separator + 1);
    const policy = parsePolicy(JSON.parse(text), catalog.record.models.length);
    if (canonicalJson(policy) !== text) return undefined;
    const verified = await verify(
      SELLER_POLICY.domain,
      { catalogSignature: catalog.signature, policy },
      hexBytes(catalog.record.nodeId),
      hexBytes(signature),
    );
    return verified ? policy : undefined;
  } catch {
    return undefined;
  }
}
