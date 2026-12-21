import {
  BUYER_AUTH_ERRORS,
  BUYER_AUTH_ROUTES,
  BUYER_AUTH_STATUS,
  BUYER_AUTH_TOKEN,
  BUYER_NODE_PROOF_DOMAIN,
  BUYER_AUTH_LIMITS as LIMIT,
  type BuyerAuthError,
} from './buyer-auth-constants';
import { canonicalJson } from './canonical';
import { publicObject } from './public-validation';
import { signingBytes, type Signer } from './signing';

export {
  BUYER_AUTH_STATUS,
  BUYER_AUTH_ERRORS,
  BUYER_AUTH_ROUTES,
  BUYER_AUTH_LIMITS,
  type BuyerAuthError,
} from './buyer-auth-constants';

export interface BuyerAuthKey {
  kid: string;
  publicKey: string;
}
export interface BuyerDeviceStart {
  deviceToken: string;
  userCode: string;
  verificationUri: typeof LIMIT.verificationUri;
  expiresIn: number;
  interval: number;
}
export interface BuyerSessionPending {
  status: typeof BUYER_AUTH_STATUS.PENDING;
  interval: number;
}
export interface BuyerSession {
  status: typeof BUYER_AUTH_STATUS.AUTHORIZED;
  accountId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  refreshExpiresAt: number;
}
function invalid(): never {
  throw new TypeError('Invalid buyer authentication data.');
}
function fields(value: unknown, keys: readonly string[]) {
  try {
    return publicObject(value, keys);
  } catch {
    return invalid();
  }
}
function text(value: unknown, pat: RegExp) {
  return typeof value === 'string' && pat.test(value) ? value : invalid();
}
function positive(value: unknown, max: number = Number.MAX_SAFE_INTEGER) {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= max
    ? value
    : invalid();
}
function hex(value: unknown) {
  return text(value, /^[0-9a-f]{64}$/u);
}
export function parseBuyerAuthKeyId(value: unknown) {
  return text(value, /^[A-Za-z0-9_-]{1,64}$/u);
}
export function parseBuyerAuthKey(value: unknown): BuyerAuthKey {
  const data = fields(value, ['kid', 'publicKey']);
  return { kid: parseBuyerAuthKeyId(data.kid), publicKey: hex(data.publicKey) };
}
export function parseBuyerDeviceStart(value: unknown): BuyerDeviceStart {
  const data = fields(value, [
    'deviceToken',
    'userCode',
    'verificationUri',
    'expiresIn',
    'interval',
  ]);
  if (data.verificationUri !== LIMIT.verificationUri) return invalid();
  return {
    deviceToken: hex(data.deviceToken),
    userCode: text(data.userCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/u),
    verificationUri: data.verificationUri,
    expiresIn: positive(data.expiresIn, LIMIT.maxDeviceSeconds),
    interval: positive(data.interval, LIMIT.maxInterval),
  };
}
export function parseBuyerSession(value: unknown): BuyerSession {
  const data = fields(value, [
    'status',
    'accountId',
    'accessToken',
    'refreshToken',
    'expiresAt',
    'refreshExpiresAt',
  ]);
  if (
    data.status !== BUYER_AUTH_STATUS.AUTHORIZED ||
    typeof data.accessToken !== 'string' ||
    data.accessToken.length > LIMIT.maxAccessChars
  )
    return invalid();
  return {
    status: data.status,
    accountId: text(data.accountId, /^[1-9][0-9]{0,19}$/u),
    accessToken: text(
      data.accessToken,
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/u,
    ),
    refreshToken: hex(data.refreshToken),
    expiresAt: positive(data.expiresAt),
    refreshExpiresAt: positive(data.refreshExpiresAt),
  };
}
export function parseBuyerSessionResult(
  value: unknown,
): BuyerSession | BuyerSessionPending {
  if (
    value &&
    typeof value === 'object' &&
    Object.getOwnPropertyDescriptor(value, 'status')?.value ===
      BUYER_AUTH_STATUS.PENDING
  ) {
    const data = fields(value, ['status', 'interval']);
    return {
      status: BUYER_AUTH_STATUS.PENDING,
      interval: positive(data.interval, LIMIT.maxInterval),
    };
  }
  return parseBuyerSession(value);
}
export function parseBuyerLogout(value: unknown): { revoked: true } {
  if (fields(value, ['revoked']).revoked !== true) return invalid();
  return { revoked: true };
}
export function parseBuyerAuthError(value: unknown): BuyerAuthError {
  const code = fields(value, ['error']).error;
  return (
    Object.values(BUYER_AUTH_ERRORS).find((item) => item === code) ?? invalid()
  );
}

const encoder = new TextEncoder();
function encode(bytes: Readonly<Uint8Array>) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}
function decode(part: string) {
  const bytes = Uint8Array.from(
    atob(part.replaceAll('-', '+').replaceAll('_', '/')),
    (character) => character.charCodeAt(0),
  );
  if (encode(bytes) !== part) return invalid();
  return bytes;
}
function segment(value: unknown) {
  return encode(encoder.encode(canonicalJson(value)));
}
function unsigned(kid: string, sub: string, iat: number) {
  const { alg, typ, aud, iss } = BUYER_AUTH_TOKEN;
  const exp = positive(iat + LIMIT.accessMs / LIMIT.msPerSecond);
  return {
    input:
      segment({ alg, typ, kid: parseBuyerAuthKeyId(kid) }) +
      '.' +
      segment({ aud, iss, iat, exp, sub: hex(sub) }),
    expiresAt: positive(exp * LIMIT.msPerSecond),
  };
}
export async function issueBuyerAccess(
  kid: string,
  buyerNodeId: string,
  nowMs: number,
  signer: Signer,
) {
  const { input, expiresAt } = unsigned(
    kid,
    buyerNodeId,
    Math.floor(positive(nowMs) / LIMIT.msPerSecond),
  );
  const signature = await signer(encoder.encode(input));
  if (signature.length !== LIMIT.signatureBytes) return invalid();
  return { accessToken: input + '.' + encode(signature), expiresAt };
}
function jsonPart(part: string): unknown {
  return JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(decode(part)),
  );
}
export async function verifiedBuyerAccessExpiry(
  token: unknown,
  buyerNodeId: string,
  keys: readonly BuyerAuthKey[],
  nowMs: number,
): Promise<number | undefined> {
  if (
    typeof token !== 'string' ||
    token.length > LIMIT.maxAccessChars ||
    !Number.isSafeInteger(nowMs)
  )
    return undefined;
  try {
    const [head, body, signature, extra] = token.split('.');
    if (
      !head ||
      !body ||
      !signature ||
      extra !== undefined ||
      signature.length !== LIMIT.signatureChars
    )
      return undefined;
    const { kid } = fields(jsonPart(head), ['alg', 'kid', 'typ']);
    const { iat } = fields(jsonPart(body), ['aud', 'iss', 'iat', 'exp', 'sub']);
    const key = keys.find((candidate) => candidate.kid === kid);
    if (
      !key ||
      typeof iat !== 'number' ||
      !Number.isSafeInteger(iat) ||
      iat < 0 ||
      iat * LIMIT.msPerSecond > nowMs
    )
      return undefined;
    const { input, expiresAt } = unsigned(key.kid, buyerNodeId, iat);
    if (nowMs >= expiresAt || input !== head + '.' + body) return undefined;
    const raw = Uint8Array.from(hex(key.publicKey).match(/../gu)!, (pair) =>
      Number.parseInt(pair, 16),
    );
    const publicKey = await crypto.subtle.importKey(
      'raw',
      raw,
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    return (await crypto.subtle.verify(
      'Ed25519',
      publicKey,
      decode(signature),
      encoder.encode(input),
    ))
      ? expiresAt
      : undefined;
  } catch {
    return undefined;
  }
}
export async function verifyBuyerAccess(
  token: unknown,
  buyerNodeId: string,
  keys: readonly BuyerAuthKey[],
  nowMs: number,
) {
  return (
    (await verifiedBuyerAccessExpiry(token, buyerNodeId, keys, nowMs)) !==
    undefined
  );
}

export type BuyerProofRoute =
  typeof BUYER_AUTH_ROUTES.COMPLETE | typeof BUYER_AUTH_ROUTES.REFRESH;

export function buyerProofBytes(
  route: BuyerProofRoute,
  buyerNodeId: string,
  token: string,
) {
  if (
    route !== BUYER_AUTH_ROUTES.COMPLETE &&
    route !== BUYER_AUTH_ROUTES.REFRESH
  )
    return invalid();
  return signingBytes(BUYER_NODE_PROOF_DOMAIN, {
    buyerNodeId: hex(buyerNodeId),
    route,
    token: hex(token),
  });
}
