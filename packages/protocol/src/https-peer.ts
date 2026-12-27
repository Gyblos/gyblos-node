import { PUBLIC_RECORD_LIMITS } from './constants';
import {
  HTTPS_PEER,
  HTTPS_PEER_ROLES,
  PEER_ALPNS,
  RESERVED_SUFFIXES,
  type HttpsPeerRole,
} from './https-peer/constants';
import {
  hexBytes,
  invalidRecord,
  publicHex,
  publicObject,
} from './public-validation';
import { signingBytes, verify } from './signing';

export {
  HTTPS_PEER,
  HTTPS_PEER_ROLES,
  type HttpsPeerRole,
} from './https-peer/constants';

export interface HttpsPeerBinding {
  origin: string;
  buyerNodeId: string;
  sellerNodeId: string;
  alpn: string;
  binding: string;
}

const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function parseHttpsOrigin(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > HTTPS_PEER.maxOriginCharacters ||
    !value.startsWith(HTTPS_PEER.scheme + '://') ||
    !URL.canParse(value)
  )
    return invalidRecord();
  const url = new URL(value);
  const labels = url.hostname.split('.');
  const suffix = labels.at(-1);
  if (
    url.origin !== value ||
    url.port !== '' ||
    labels.length < 2 ||
    !labels.every((label) => dnsLabel.test(label)) ||
    !suffix ||
    !/^[a-z]{2,63}$/.test(suffix) ||
    RESERVED_SUFFIXES.some((reserved) => suffix === reserved)
  )
    return invalidRecord();
  return value;
}

function proof(role: HttpsPeerRole, binding: HttpsPeerBinding) {
  const item = publicObject(binding, [
    'origin',
    'buyerNodeId',
    'sellerNodeId',
    'alpn',
    'binding',
  ]);
  const { alpn } = item;
  if (
    (role !== HTTPS_PEER_ROLES.BUYER && role !== HTTPS_PEER_ROLES.SELLER) ||
    typeof alpn !== 'string' ||
    !PEER_ALPNS.some((known) => alpn === known)
  )
    return invalidRecord();
  return {
    role,
    origin: parseHttpsOrigin(item.origin),
    buyerNodeId: publicHex(
      item.buyerNodeId,
      PUBLIC_RECORD_LIMITS.publicKeyBytes,
    ),
    sellerNodeId: publicHex(
      item.sellerNodeId,
      PUBLIC_RECORD_LIMITS.publicKeyBytes,
    ),
    alpn,
    binding: publicHex(item.binding, HTTPS_PEER.exporterLength),
  };
}

export function httpsPeerProofBytes(
  role: HttpsPeerRole,
  binding: HttpsPeerBinding,
) {
  return signingBytes(HTTPS_PEER.domain, proof(role, binding));
}

export async function verifyHttpsPeerProof(
  role: HttpsPeerRole,
  binding: HttpsPeerBinding,
  signature: unknown,
): Promise<boolean> {
  try {
    const message = proof(role, binding);
    const node =
      role === HTTPS_PEER_ROLES.BUYER
        ? message.buyerNodeId
        : message.sellerNodeId;
    return await verify(
      HTTPS_PEER.domain,
      message,
      hexBytes(node),
      hexBytes(publicHex(signature, PUBLIC_RECORD_LIMITS.signatureBytes)),
    );
  } catch {
    return false;
  }
}
