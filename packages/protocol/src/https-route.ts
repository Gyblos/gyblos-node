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
  invalidRecord,
  publicHex,
  PublicRecordError,
} from './public-validation';
import { sign, verify, type Signer } from './signing';

export type DiscoveryTransport =
  typeof SELLER_HTTPS.auto | typeof HTTPS_PEER.scheme;

const maxProofCharacters =
  SELLER_HTTPS.dualPrefix.length +
  HTTPS_PEER.maxOriginCharacters +
  1 +
  PUBLIC_RECORD_LIMITS.signatureBytes *
    PUBLIC_RECORD_LIMITS.hexCharactersPerByte;

export function hasIrohMarker(proof: string) {
  return proof.startsWith(SELLER_HTTPS.dualPrefix);
}

function route(
  origin: string,
  presenceSignature: string,
  irohAvailable: boolean,
) {
  if (typeof irohAvailable !== 'boolean') return invalidRecord();
  return {
    origin: parseHttpsOrigin(origin),
    presenceSignature,
    ...(irohAvailable && { irohAvailable }),
  };
}

export async function sellerHttpsProof(
  presence: SignedPublicV2,
  origin: string | undefined,
  signer: Signer,
  irohAvailable = false,
): Promise<string | undefined> {
  if (
    presence.record.kind !== PUBLIC_RECORD_KINDS.PRESENCE ||
    origin === undefined
  )
    return undefined;
  const signature = await sign(
    SELLER_HTTPS.domain,
    route(origin, presence.signature, irohAvailable),
    signer,
  );
  return (
    (irohAvailable ? SELLER_HTTPS.dualPrefix : '') +
    origin +
    ':' +
    bytesHex(signature)
  );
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
    const dual = hasIrohMarker(proof);
    const value = route(
      proof.slice(dual ? SELLER_HTTPS.dualPrefix.length : 0, separator),
      presence.signature,
      dual,
    );
    const signature = publicHex(
      proof.slice(separator + 1),
      PUBLIC_RECORD_LIMITS.signatureBytes,
    );
    const valid = await verify(
      SELLER_HTTPS.domain,
      value,
      hexBytes(presence.record.nodeId),
      hexBytes(signature),
    );
    return valid ? value.origin : null;
  } catch (error) {
    if (error instanceof PublicRecordError) return null;
    throw error;
  }
}
