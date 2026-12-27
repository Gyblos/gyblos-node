import {
  PUBLIC_RECORD_KINDS,
  PUBLIC_RECORD_LIMITS,
  SELLER_HTTPS,
} from './constants';
import type { SignedPublicV2 } from './control-types';
import { HTTPS_PEER, parseHttpsOrigin } from './https-peer';
import {
  bytesHex,
  hexBytes,
  publicHex,
  PublicRecordError,
} from './public-validation';
import { sign, verify, type Signer } from './signing';

const maxProofCharacters =
  HTTPS_PEER.maxOriginCharacters +
  1 +
  PUBLIC_RECORD_LIMITS.signatureBytes *
    PUBLIC_RECORD_LIMITS.hexCharactersPerByte;

export async function sellerHttpsProof(
  presence: SignedPublicV2,
  origin: string | undefined,
  signer: Signer,
): Promise<string | undefined> {
  if (
    presence.record.kind !== PUBLIC_RECORD_KINDS.PRESENCE ||
    origin === undefined
  )
    return undefined;
  const signature = await sign(
    SELLER_HTTPS.domain,
    { origin: parseHttpsOrigin(origin), presenceSignature: presence.signature },
    signer,
  );
  return origin + ':' + bytesHex(signature);
}

export async function verifiedSellerHttpsOrigin(
  presence: SignedPublicV2,
  proof?: unknown,
): Promise<string | null> {
  if (
    presence.record.kind !== PUBLIC_RECORD_KINDS.PRESENCE ||
    typeof proof !== 'string' ||
    proof.length > maxProofCharacters
  )
    return null;
  try {
    const separator = proof.lastIndexOf(':');
    const origin = parseHttpsOrigin(proof.slice(0, separator));
    const signature = publicHex(
      proof.slice(separator + 1),
      PUBLIC_RECORD_LIMITS.signatureBytes,
    );
    const valid = await verify(
      SELLER_HTTPS.domain,
      { origin, presenceSignature: presence.signature },
      hexBytes(presence.record.nodeId),
      hexBytes(signature),
    );
    return valid ? origin : null;
  } catch (error) {
    if (error instanceof PublicRecordError) return null;
    throw error;
  }
}
