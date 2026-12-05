// Validates the private permission ledger; it contains hashes and financial amounts, never prompts.
import { BUYER_API, buyerAtomic } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_CHARGE,
  BUYER_KEY_CODES,
  buyerKeyFail,
  keyObject,
  parseBuyerApiKeyRetirement,
  parseBuyerApiKeySummary,
  parseBuyerKeyScope,
  type BuyerApiKeyRetirement,
  type BuyerApiKeySummary,
  type BuyerKeyCharge,
  type BuyerKeyScope,
} from '@gyblos/protocol/buyer-api-keys';
import type { InferenceUsage } from '@gyblos/protocol/inference';

export interface BuyerKeyRecord extends BuyerApiKeySummary {
  digest: string;
}
export interface BuyerKeyReservation {
  id: string;
  keyId: string;
  maxAtomic: string;
  requestId: string;
  requestDigest: string;
  sellerNodeId: string;
  executionDigest?: string;
}
export interface BuyerKeyState {
  version: typeof BUYER_API_KEYS.LEDGER_VERSION;
  scope: BuyerKeyScope;
  keys: BuyerKeyRecord[];
  pending: BuyerKeyReservation[];
  retired: BuyerApiKeyRetirement;
}
export function emptyBuyerKeyRetirement(): BuyerApiKeyRetirement {
  return {
    count: 0,
    limitAtomic: '0',
    spentAtomic: '0',
    settledAtomic: '0',
    approvedAtomic: '0',
  };
}
function parseKey(value: unknown): BuyerKeyRecord {
  const row = keyObject(value, [
    'id',
    'name',
    'limitAtomic',
    'spentAtomic',
    'settledAtomic',
    'approvedAtomic',
    'reservedAtomic',
    'revoked',
    'digest',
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
  const { digest, digestPrefix, ...summary } = row;
  if (typeof digest !== 'string' || !BUYER_API_KEYS.DIGEST_PATTERN.test(digest))
    return buyerKeyFail();
  const expectedPrefix = digest.slice(0, BUYER_API_KEYS.DIGEST_PREFIX_CHARS);
  if (digestPrefix !== undefined && digestPrefix !== expectedPrefix)
    return buyerKeyFail();
  return {
    ...parseBuyerApiKeySummary({ ...summary, digestPrefix: expectedPrefix }),
    digest,
  };
}
function reservation(value: unknown): BuyerKeyReservation {
  const row = keyObject(value, [
    'id',
    'keyId',
    'maxAtomic',
    'requestId',
    'requestDigest',
    'sellerNodeId',
    ...(value &&
    typeof value === 'object' &&
    Object.hasOwn(value, 'executionDigest')
      ? ['executionDigest']
      : []),
  ]);
  if (
    (row.executionDigest !== undefined &&
      (typeof row.executionDigest !== 'string' ||
        !BUYER_API_KEYS.DIGEST_PATTERN.test(row.executionDigest))) ||
    typeof row.id !== 'string' ||
    !BUYER_API.POLICY_PATTERN.test(row.id) ||
    typeof row.keyId !== 'string' ||
    !BUYER_API.POLICY_PATTERN.test(row.keyId) ||
    !buyerAtomic(row.maxAtomic) ||
    typeof row.requestId !== 'string' ||
    !row.requestId ||
    row.requestId.length > BUYER_API_KEYS.MAX_BINDING ||
    typeof row.requestDigest !== 'string' ||
    !BUYER_API_KEYS.DIGEST_PATTERN.test(row.requestDigest) ||
    typeof row.sellerNodeId !== 'string' ||
    !BUYER_API_KEYS.DIGEST_PATTERN.test(row.sellerNodeId)
  )
    return buyerKeyFail();
  return {
    id: row.id,
    keyId: row.keyId,
    maxAtomic: row.maxAtomic,
    requestId: row.requestId,
    requestDigest: row.requestDigest,
    sellerNodeId: row.sellerNodeId,
    ...(typeof row.executionDigest === 'string' && {
      executionDigest: row.executionDigest,
    }),
  };
}
export function buyerKeyState(
  text: string | undefined,
  scope: BuyerKeyScope,
): BuyerKeyState {
  if (text === undefined)
    return {
      version: BUYER_API_KEYS.LEDGER_VERSION,
      scope,
      keys: [],
      pending: [],
      retired: emptyBuyerKeyRetirement(),
    };
  try {
    const value: unknown = JSON.parse(text);
    const rawVersion =
      value && typeof value === 'object' && 'version' in value
        ? value.version
        : undefined;
    const legacy = rawVersion === BUYER_API_KEYS.VERSION;
    const current = rawVersion === BUYER_API_KEYS.LEDGER_VERSION;
    if (!legacy && !current) return buyerKeyFail();
    const row = keyObject(value, [
      'version',
      'scope',
      'keys',
      'pending',
      ...(current ? ['retired'] : []),
    ]);
    const savedScope = parseBuyerKeyScope(row.scope);
    if (
      savedScope.network !== scope.network ||
      savedScope.mint !== scope.mint ||
      savedScope.payer !== scope.payer ||
      !Array.isArray(row.keys) ||
      row.keys.length > BUYER_API_KEYS.MAX_KEYS ||
      !Array.isArray(row.pending) ||
      row.pending.length > BUYER_API_KEYS.MAX_KEYS
    )
      return buyerKeyFail();
    const keys = row.keys.map(parseKey);
    const pending = row.pending.map(reservation);
    if (
      new Set(keys.map((key) => key.id)).size !== keys.length ||
      new Set(keys.map((key) => key.digest)).size !== keys.length ||
      new Set(pending.map((item) => item.id)).size !== pending.length ||
      pending.some((item) => !keys.some((key) => key.id === item.keyId))
    )
      return buyerKeyFail();
    for (const key of keys)
      if (
        pending
          .filter((item) => item.keyId === key.id)
          .reduce((sum, item) => sum + BigInt(item.maxAtomic), 0n) !==
        BigInt(key.reservedAtomic)
      )
        return buyerKeyFail();
    if (
      current &&
      keys.some(
        (key) => key.revoked && !pending.some((item) => item.keyId === key.id),
      )
    )
      return buyerKeyFail();
    return retireBuyerKeys({
      version: BUYER_API_KEYS.LEDGER_VERSION,
      scope: savedScope,
      keys,
      pending,
      retired: current
        ? parseBuyerApiKeyRetirement(row.retired)
        : emptyBuyerKeyRetirement(),
    });
  } catch {
    return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
  }
}
export function retireBuyerKeys(state: BuyerKeyState): BuyerKeyState {
  const retiring = state.keys.filter(
    (key) =>
      key.revoked && !state.pending.some((pending) => pending.keyId === key.id),
  );
  if (!retiring.length) return state;
  const counted =
    retiring.some(
      (key) => key.tokensIn !== undefined || key.tokensOut !== undefined,
    ) ||
    state.retired.tokensIn !== undefined ||
    state.retired.tokensOut !== undefined;
  const retired = retiring.reduce(
    (total, key) => ({
      count: total.count + 1,
      limitAtomic: String(BigInt(total.limitAtomic) + BigInt(key.limitAtomic)),
      spentAtomic: String(BigInt(total.spentAtomic) + BigInt(key.spentAtomic)),
      settledAtomic: String(
        BigInt(total.settledAtomic) + BigInt(key.settledAtomic),
      ),
      approvedAtomic: String(
        BigInt(total.approvedAtomic) + BigInt(key.approvedAtomic),
      ),
      ...(counted && {
        tokensIn: sumTokens(total.tokensIn ?? 0, key.tokensIn ?? 0),
        tokensOut: sumTokens(total.tokensOut ?? 0, key.tokensOut ?? 0),
      }),
    }),
    state.retired,
  );
  return {
    ...state,
    keys: state.keys.filter(
      (key) => !retiring.some((item) => item.id === key.id),
    ),
    retired: parseBuyerApiKeyRetirement(retired),
  };
}

export function keyReservation(
  value: Omit<BuyerKeyReservation, 'id' | 'keyId'>,
  id: string,
  keyId: string,
) {
  return reservation({ ...value, id, keyId });
}

export function buyerKeyReviewQueue(
  pendingRows: readonly BuyerKeyReservation[],
  active: ReadonlyMap<string, AbortController>,
  checked: ReadonlySet<string>,
  manual: boolean,
) {
  const pending = pendingRows.filter(
    (row) =>
      !active.has(row.id) &&
      !pendingRows.some(
        (other) =>
          other.id !== row.id &&
          other.requestId === row.requestId &&
          other.sellerNodeId === row.sellerNodeId,
      ),
  );
  const unchecked = pending.filter((row) => !checked.has(row.id));
  return manual
    ? [...unchecked, ...pending.filter((row) => checked.has(row.id))]
    : unchecked;
}

export function bindKeyExecution(
  pending: readonly BuyerKeyReservation[],
  id: string,
  keyId: string,
  requestId: string,
  executionDigest: string,
  signal: AbortSignal,
) {
  const current = pending.find((item) => item.id === id);
  if (
    !current ||
    current.requestId !== requestId ||
    current.executionDigest ||
    signal.aborted
  )
    return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
  const bound = keyReservation({ ...current, executionDigest }, id, keyId);
  return pending.map((item) => (item.id === id ? bound : item));
}

function tokenCount(value: number) {
  return Number.isFinite(value)
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.trunc(value)))
    : 0;
}
function sumTokens(base: number, added: number) {
  return Math.min(
    Number.MAX_SAFE_INTEGER,
    tokenCount(base) + tokenCount(added),
  );
}

export function parseCompletedKey(
  key: BuyerKeyState['keys'][number],
  reserved: string,
  charge: string,
  kind: BuyerKeyCharge,
  usage?: InferenceUsage,
) {
  const { digest: secretDigest, ...summary } = key;
  return {
    ...parseBuyerApiKeySummary({
      ...summary,
      ...(usage && {
        tokensIn: sumTokens(key.tokensIn ?? 0, usage.inputTokens),
        tokensOut: sumTokens(key.tokensOut ?? 0, usage.outputTokens),
      }),
      reservedAtomic: String(BigInt(key.reservedAtomic) - BigInt(reserved)),
      spentAtomic: String(BigInt(key.spentAtomic) + BigInt(charge)),
      settledAtomic: String(
        BigInt(key.settledAtomic) +
          (kind === BUYER_KEY_CHARGE.SETTLED ? BigInt(charge) : 0n),
      ),
      approvedAtomic: String(
        BigInt(key.approvedAtomic) +
          (kind === BUYER_KEY_CHARGE.APPROVED ? BigInt(charge) : 0n),
      ),
    }),
    digest: secretDigest,
  };
}
