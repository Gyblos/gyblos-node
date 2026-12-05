// Public local-buyer key contracts; credentials never enter signed inference messages.
import { buyerAtomic } from './buyer-api';
import {
  BUYER_API,
  BUYER_API_KEYS,
  BUYER_KEY_ACTION,
  BUYER_KEY_CODES,
  type BuyerKeyCode,
} from './buyer-api/constants';

export {
  BUYER_API_KEYS,
  BUYER_KEY_ACTION,
  BUYER_KEY_CHARGE,
  BUYER_KEY_CODES,
  type BuyerKeyCharge,
  type BuyerKeyCode,
} from './buyer-api/constants';
export class BuyerApiKeyError extends Error {
  constructor(readonly code: BuyerKeyCode) {
    super(code);
    this.name = 'BuyerApiKeyError';
  }
}
export function buyerKeyFail(
  code: BuyerKeyCode = BUYER_KEY_CODES.INVALID,
): never {
  throw new BuyerApiKeyError(code);
}
export interface BuyerKeyScope {
  network: string;
  mint: string;
  payer: string;
}
export interface BuyerApiKeySummary {
  id: string;
  name: string;
  limitAtomic: string;
  spentAtomic: string;
  settledAtomic: string;
  approvedAtomic: string;
  reservedAtomic: string;
  revoked: boolean;
  tokensIn?: number;
  tokensOut?: number;
  expiresAt?: number;
  digestPrefix?: string;
}
export interface BuyerApiKeyRetirement {
  count: number;
  limitAtomic: string;
  spentAtomic: string;
  settledAtomic: string;
  approvedAtomic: string;
  tokensIn?: number;
  tokensOut?: number;
}
export interface BuyerApiKeysSnapshot {
  version: typeof BUYER_API_KEYS.VERSION;
  scope: BuyerKeyScope;
  keys: BuyerApiKeySummary[];
  retired?: BuyerApiKeyRetirement;
  blocked: boolean;
}
export function keyObject(value: unknown, names: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return buyerKeyFail();
  const fields = Object.fromEntries(Object.entries(value));
  if (Object.keys(fields).sort().join(',') !== [...names].sort().join(','))
    return buyerKeyFail();
  return fields;
}
export function parseBuyerKeyScope(value: unknown): BuyerKeyScope {
  const row = keyObject(value, ['network', 'mint', 'payer']);
  if (
    typeof row.network !== 'string' ||
    !row.network ||
    row.network.length > BUYER_API_KEYS.MAX_BINDING ||
    typeof row.mint !== 'string' ||
    !BUYER_API.ADDRESS_PATTERN.test(row.mint) ||
    typeof row.payer !== 'string' ||
    !BUYER_API.ADDRESS_PATTERN.test(row.payer)
  )
    return buyerKeyFail();
  return { network: row.network, mint: row.mint, payer: row.payer };
}
function expiry(row: Record<string, unknown>) {
  if (
    row.expiresAt !== undefined &&
    (typeof row.expiresAt !== 'number' ||
      !Number.isSafeInteger(row.expiresAt) ||
      row.expiresAt < 1)
  )
    buyerKeyFail();
  return typeof row.expiresAt === 'number' ? row.expiresAt : undefined;
}
function digestPrefix(row: Record<string, unknown>) {
  if (
    row.digestPrefix !== undefined &&
    (typeof row.digestPrefix !== 'string' ||
      row.digestPrefix.length !== BUYER_API_KEYS.DIGEST_PREFIX_CHARS ||
      !/^[0-9a-f]+$/.test(row.digestPrefix))
  )
    buyerKeyFail();
  return typeof row.digestPrefix === 'string' ? row.digestPrefix : undefined;
}
function buyerTokens(value: unknown) {
  if (
    value !== undefined &&
    (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
  )
    buyerKeyFail();
  return typeof value === 'number' ? value : undefined;
}

export function parseBuyerApiKeySummary(value: unknown): BuyerApiKeySummary {
  const row = keyObject(value, [
    'id',
    'name',
    'limitAtomic',
    'spentAtomic',
    'settledAtomic',
    'approvedAtomic',
    'reservedAtomic',
    'revoked',
    ...(value && typeof value === 'object' && Object.hasOwn(value, 'tokensIn')
      ? ['tokensIn']
      : []),
    ...(value && typeof value === 'object' && Object.hasOwn(value, 'tokensOut')
      ? ['tokensOut']
      : []),
    ...(value && typeof value === 'object' && Object.hasOwn(value, 'expiresAt')
      ? ['expiresAt']
      : []),
    ...(value &&
    typeof value === 'object' &&
    Object.hasOwn(value, 'digestPrefix')
      ? ['digestPrefix']
      : []),
  ]);
  if (
    typeof row.id !== 'string' ||
    !BUYER_API.POLICY_PATTERN.test(row.id) ||
    typeof row.name !== 'string' ||
    !row.name.trim() ||
    row.name.length > BUYER_API_KEYS.MAX_NAME ||
    typeof row.revoked !== 'boolean' ||
    !buyerAtomic(row.limitAtomic) ||
    !buyerAtomic(row.spentAtomic) ||
    !buyerAtomic(row.settledAtomic) ||
    !buyerAtomic(row.approvedAtomic) ||
    !buyerAtomic(row.reservedAtomic) ||
    BigInt(row.spentAtomic) !==
      BigInt(row.settledAtomic) + BigInt(row.approvedAtomic) ||
    BigInt(row.spentAtomic) + BigInt(row.reservedAtomic) >
      BigInt(row.limitAtomic)
  )
    return buyerKeyFail();
  const expiresAt = expiry(row);
  const prefix = digestPrefix(row);
  const tokensIn = buyerTokens(row.tokensIn);
  const tokensOut = buyerTokens(row.tokensOut);
  return {
    id: row.id,
    name: row.name,
    limitAtomic: row.limitAtomic,
    spentAtomic: row.spentAtomic,
    settledAtomic: row.settledAtomic,
    approvedAtomic: row.approvedAtomic,
    reservedAtomic: row.reservedAtomic,
    revoked: row.revoked,
    ...(tokensIn !== undefined && { tokensIn }),
    ...(tokensOut !== undefined && { tokensOut }),
    ...(expiresAt !== undefined && { expiresAt }),
    ...(prefix !== undefined && { digestPrefix: prefix }),
  };
}
function retiredAtomic(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= BUYER_API_KEYS.MAX_RETIRED_ATOMIC_DIGITS &&
    /^(0|[1-9][0-9]*)$/.test(value)
  );
}
export function parseBuyerApiKeyRetirement(
  value: unknown,
): BuyerApiKeyRetirement {
  const row = keyObject(value, [
    'count',
    'limitAtomic',
    'spentAtomic',
    'settledAtomic',
    'approvedAtomic',
    ...(value && typeof value === 'object' && Object.hasOwn(value, 'tokensIn')
      ? ['tokensIn']
      : []),
    ...(value && typeof value === 'object' && Object.hasOwn(value, 'tokensOut')
      ? ['tokensOut']
      : []),
  ]);
  const tokensIn = buyerTokens(row.tokensIn);
  const tokensOut = buyerTokens(row.tokensOut);
  if (
    typeof row.count !== 'number' ||
    !Number.isSafeInteger(row.count) ||
    row.count < 0 ||
    !retiredAtomic(row.limitAtomic) ||
    !retiredAtomic(row.spentAtomic) ||
    !retiredAtomic(row.settledAtomic) ||
    !retiredAtomic(row.approvedAtomic) ||
    BigInt(row.spentAtomic) !==
      BigInt(row.settledAtomic) + BigInt(row.approvedAtomic) ||
    BigInt(row.spentAtomic) > BigInt(row.limitAtomic) ||
    (row.count === 0 &&
      (row.limitAtomic !== '0' ||
        row.spentAtomic !== '0' ||
        row.settledAtomic !== '0' ||
        row.approvedAtomic !== '0' ||
        !!tokensIn ||
        !!tokensOut))
  )
    return buyerKeyFail();
  return {
    count: row.count,
    limitAtomic: row.limitAtomic,
    spentAtomic: row.spentAtomic,
    settledAtomic: row.settledAtomic,
    approvedAtomic: row.approvedAtomic,
    ...(tokensIn !== undefined && { tokensIn }),
    ...(tokensOut !== undefined && { tokensOut }),
  };
}
export function parseBuyerApiKeysSnapshot(
  value: unknown,
): BuyerApiKeysSnapshot {
  const retired =
    !!value && typeof value === 'object' && Object.hasOwn(value, 'retired');
  const row = keyObject(value, [
    'version',
    'scope',
    'keys',
    'blocked',
    ...(retired ? ['retired'] : []),
  ]);
  if (
    row.version !== BUYER_API_KEYS.VERSION ||
    !Array.isArray(row.keys) ||
    row.keys.length > BUYER_API_KEYS.MAX_KEYS ||
    typeof row.blocked !== 'boolean'
  )
    return buyerKeyFail();
  const keys = row.keys.map(parseBuyerApiKeySummary);
  if (new Set(keys.map((key) => key.id)).size !== keys.length)
    return buyerKeyFail();
  return {
    version: row.version,
    scope: parseBuyerKeyScope(row.scope),
    keys,
    ...(retired ? { retired: parseBuyerApiKeyRetirement(row.retired) } : {}),
    blocked: row.blocked,
  };
}

export type BuyerApiKeyCommand =
  | {
      action: typeof BUYER_KEY_ACTION.CREATE;
      name: string;
      limitAtomic: string;
      expiresAt?: number;
    }
  | { action: typeof BUYER_KEY_ACTION.REVOKE; id: string };
export function parseBuyerApiKeyCommand(value: unknown): BuyerApiKeyCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return buyerKeyFail();
  const row = Object.fromEntries(Object.entries(value));
  if (row.action === BUYER_KEY_ACTION.CREATE) {
    keyObject(row, [
      'action',
      'name',
      'limitAtomic',
      ...(Object.hasOwn(row, 'expiresAt') ? ['expiresAt'] : []),
    ]);
    if (
      typeof row.name !== 'string' ||
      !row.name.trim() ||
      row.name.length > BUYER_API_KEYS.MAX_NAME ||
      !buyerAtomic(row.limitAtomic)
    )
      return buyerKeyFail();
    expiry(row);
    return {
      action: row.action,
      name: row.name.trim(),
      limitAtomic: row.limitAtomic,
      ...(typeof row.expiresAt === 'number' && { expiresAt: row.expiresAt }),
    };
  }
  if (row.action === BUYER_KEY_ACTION.REVOKE) {
    keyObject(row, ['action', 'id']);
    if (typeof row.id !== 'string' || !BUYER_API.POLICY_PATTERN.test(row.id))
      return buyerKeyFail();
    return { action: row.action, id: row.id };
  }
  return buyerKeyFail();
}
export function parseBuyerApiKeysReply(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return buyerKeyFail();
  const row = Object.fromEntries(Object.entries(value));
  keyObject(
    row,
    row.created === undefined ? ['snapshot'] : ['snapshot', 'created'],
  );
  const snapshot = parseBuyerApiKeysSnapshot(row.snapshot);
  if (row.created === undefined) return { snapshot, created: undefined };
  const created = keyObject(row.created, ['id', 'secret']);
  if (
    typeof created.id !== 'string' ||
    !snapshot.keys.some((key) => key.id === created.id && !key.revoked) ||
    typeof created.secret !== 'string' ||
    !BUYER_API_KEYS.TOKEN_PATTERN.test(created.secret)
  )
    return buyerKeyFail();
  return { snapshot, created: { id: created.id, secret: created.secret } };
}
