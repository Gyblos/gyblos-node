import {
  verifyBuyerAccess,
  type BuyerAuthKey,
} from '@gyblos/protocol/buyer-auth';

const JWT_PARTS = 3;
const BEARER = /^Bearer ([A-Za-z0-9_.-]+)$/u;
const NODE_ID = /^[0-9a-f]{64}$/u;

export function bearerToken(header: string | undefined): string | undefined {
  return BEARER.exec(header ?? '')?.[1];
}

function claims(part: string): unknown {
  const base64 = part.replaceAll('-', '+').replaceAll('_', '/');
  return JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)),
    ),
  );
}

export function subjectOf(token: string): string | undefined {
  const parts = token.split('.');
  if (parts.length !== JWT_PARTS) return undefined;
  try {
    const body = claims(parts[1]!);
    if (
      typeof body === 'object' &&
      body !== null &&
      'sub' in body &&
      typeof body.sub === 'string' &&
      NODE_ID.test(body.sub)
    )
      return body.sub;
  } catch {
    return undefined;
  }
  return undefined;
}

export async function authorize(
  token: string,
  keys: readonly BuyerAuthKey[],
  nowMs: number,
): Promise<string | undefined> {
  const node = subjectOf(token);
  if (node === undefined) return undefined;
  return (await verifyBuyerAccess(token, node, keys, nowMs)) ? node : undefined;
}
