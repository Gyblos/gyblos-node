// Validates the private permission ledger; it contains hashes and financial amounts, never prompts.
import type { ForgottenQuestion } from '@gyblos/payments-upto/batch-session';
import { BUYER_API, buyerAtomic } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_CHARGE,
  BUYER_KEY_CODES,
  BuyerApiKeyError,
  buyerKeyFail,
  keyObject,
  parseBuyerApiKeySummary,
  parseBuyerKeyScope,
  type BuyerApiKeysSnapshot,
  type BuyerApiKeySummary,
  type BuyerKeyCharge,
  type BuyerKeyScope,
} from '@gyblos/protocol/buyer-api-keys';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import { BUYER_API_KEY_STORAGE } from './constants';
import {
  readManagedReceipts,
  withManagedReceipt,
  type ManagedEvidence,
  type ManagedReceipt,
} from './managed-receipt';
import { bounded } from './operation';

export interface BuyerApiKeyFiles {
  read(): Promise<string | undefined>;
  write(text: string): Promise<void>;
  close?(): Promise<void>;
}
interface BuyerKeyRecord extends BuyerApiKeySummary {
  digest: string;
}
interface BuyerKeyReservation {
  id: string;
  keyId: string;
  maxAtomic: string;
  requestId: string;
  requestDigest: string;
  sellerNodeId: string;
  executionDigest?: string;
  managedRequestId?: string;
}
export interface FollowedKeys {
  reviewable(): readonly Readonly<BuyerKeyReservation>[];
  reconcileAbandoned(manual: boolean): Promise<void>;
}
export interface KeyFollowUp {
  schedule(keys: FollowedKeys): void;
  stop(): void;
}
export interface BuyerKeyState {
  version: typeof BUYER_API_KEYS.VERSION;
  scope: BuyerKeyScope;
  keys: BuyerKeyRecord[];
  pending: BuyerKeyReservation[];
  managedReceipts?: ManagedReceipt[];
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
    ...(value && typeof value === 'object' && Object.hasOwn(value, 'hint')
      ? ['hint']
      : []),
  ]);
  const { digest, ...summary } = row;
  if (typeof digest !== 'string' || !BUYER_API_KEYS.DIGEST_PATTERN.test(digest))
    return buyerKeyFail();
  return { ...parseBuyerApiKeySummary(summary), digest };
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
    Object.hasOwn(value, 'managedRequestId')
      ? ['managedRequestId']
      : []),
    ...(value &&
    typeof value === 'object' &&
    Object.hasOwn(value, 'executionDigest')
      ? ['executionDigest']
      : []),
  ]);
  if (
    (row.managedRequestId !== undefined &&
      (typeof row.managedRequestId !== 'string' ||
        !BUYER_API.POLICY_PATTERN.test(row.managedRequestId))) ||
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
    ...(typeof row.managedRequestId === 'string' && {
      managedRequestId: row.managedRequestId,
    }),
    ...(typeof row.executionDigest === 'string' && {
      executionDigest: row.executionDigest,
    }),
  };
}
const pendingLimit = SESSION_BLOCKS.maxWindow + BUYER_API_KEYS.MAX_KEYS;
const managedReceiptReserveBytes = 1024;

export function buyerKeyText(before: BuyerKeyState, next: BuyerKeyState) {
  const text = JSON.stringify(next);
  let remaining = BUYER_API_KEY_STORAGE.MAX_BYTES - Buffer.byteLength(text);
  if (
    next.keys.length > before.keys.length ||
    next.pending.length > before.pending.length
  ) {
    const unbound = next.pending.filter((item) => !item.executionDigest);
    if (unbound.length)
      remaining -=
        (JSON.stringify({ executionDigest: unbound[0]!.requestDigest }).length -
          1) *
        unbound.length;
    const managed = next.pending.filter((item) => item.managedRequestId);
    remaining -= managed.length * managedReceiptReserveBytes;
  }
  if (remaining < 0) buyerKeyFail(BUYER_KEY_CODES.CAPACITY);
  return text;
}

export function buyerKeyState(
  text: string | undefined,
  scope: BuyerKeyScope,
): BuyerKeyState {
  if (text === undefined)
    return { version: BUYER_API_KEYS.VERSION, scope, keys: [], pending: [] };
  try {
    const value: unknown = JSON.parse(text);
    const row = keyObject(value, [
      'version',
      'scope',
      'keys',
      'pending',
      ...(value &&
      typeof value === 'object' &&
      Object.hasOwn(value, 'managedReceipts')
        ? ['managedReceipts']
        : []),
    ]);
    const savedScope = parseBuyerKeyScope(row.scope);
    if (
      row.version !== BUYER_API_KEYS.VERSION ||
      savedScope.network !== scope.network ||
      savedScope.mint !== scope.mint ||
      savedScope.payer !== scope.payer ||
      !Array.isArray(row.keys) ||
      row.keys.length > BUYER_API_KEYS.MAX_KEYS ||
      !Array.isArray(row.pending) ||
      row.pending.length > pendingLimit
    )
      return buyerKeyFail();
    const keys = row.keys.map(parseKey);
    const pending = row.pending.map(reservation);
    const managedReceipts =
      row.managedReceipts === undefined
        ? []
        : readManagedReceipts(row.managedReceipts);
    const managed = pending.flatMap((item) =>
      item.managedRequestId ? [item.keyId + '/' + item.managedRequestId] : [],
    );
    for (const item of managedReceipts) {
      if (!keys.some((key) => key.id === item.keyId)) return buyerKeyFail();
      managed.push(item.keyId + '/' + item.requestId);
    }
    if (
      new Set(managed).size !== managed.length ||
      new Set(keys.map((key) => key.id)).size !== keys.length ||
      new Set(keys.map((key) => key.digest)).size !== keys.length ||
      new Set(pending.map((item) => item.id)).size !== pending.length ||
      pending.some((item) => !keys.some((key) => key.id === item.keyId))
    )
      return buyerKeyFail();
    for (const key of keys) {
      const held = pending.filter((item) => item.keyId === key.id);
      if (
        held.length > SESSION_BLOCKS.maxWindow ||
        held.reduce((sum, item) => sum + BigInt(item.maxAtomic), 0n) !==
          BigInt(key.reservedAtomic)
      )
        return buyerKeyFail();
    }
    return {
      version: row.version,
      scope: savedScope,
      keys,
      pending,
      ...(managedReceipts.length && { managedReceipts }),
    };
  } catch {
    return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
  }
}
export function withReservation(
  state: BuyerKeyState,
  pending: BuyerKeyReservation,
): BuyerKeyState {
  return {
    ...state,
    keys: state.keys.map((item) =>
      item.id === pending.keyId
        ? {
            ...item,
            reservedAtomic: String(
              BigInt(item.reservedAtomic) + BigInt(pending.maxAtomic),
            ),
          }
        : item,
    ),
    pending: [...state.pending, pending],
  };
}
export function keyReservation(
  state: BuyerKeyState,
  value: Omit<BuyerKeyReservation, 'id' | 'keyId'>,
  id: string,
  keyId: string,
) {
  if (
    state.managedReceipts?.some(
      (row) => row.keyId === keyId && row.requestId === value.managedRequestId,
    ) ||
    state.pending.some(
      (item) =>
        item.id === id ||
        (value.managedRequestId !== undefined &&
          item.keyId === keyId &&
          item.managedRequestId === value.managedRequestId),
    )
  )
    return buyerKeyFail();
  if (
    state.pending.length >= pendingLimit ||
    state.pending.filter((row) => row.keyId === keyId).length >=
      SESSION_BLOCKS.maxWindow
  )
    return buyerKeyFail(BUYER_KEY_CODES.CAPACITY);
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
  const bound = reservation({ ...current, executionDigest });
  return pending.map((item) => (item.id === id ? bound : item));
}

export function withCompletedKey(
  state: BuyerKeyState,
  id: string,
  charge: string,
  kind: BuyerKeyCharge,
  evidence?: ManagedEvidence,
): BuyerKeyState {
  const pending = state.pending.find((entry) => entry.id === id);
  if (
    !pending ||
    !buyerAtomic(charge) ||
    BigInt(charge) > BigInt(pending.maxAtomic) ||
    !Object.values(BUYER_KEY_CHARGE).includes(kind)
  )
    return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
  return {
    ...state,
    keys: state.keys.map((key) =>
      key.id === pending.keyId
        ? parseCompletedKey(key, pending.maxAtomic, charge, kind)
        : key,
    ),
    pending: state.pending.filter((entry) => entry.id !== id),
    ...withManagedReceipt(state, pending, charge, kind, evidence),
  };
}
function parseCompletedKey(
  key: BuyerKeyState['keys'][number],
  reserved: string,
  charge: string,
  kind: BuyerKeyCharge,
) {
  const { digest: secretDigest, ...summary } = key;
  return {
    ...parseBuyerApiKeySummary({
      ...summary,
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

export function unusedKey(
  id: string,
  name: string,
  limitAtomic: string,
  hint: string,
) {
  return parseBuyerApiKeySummary({
    id,
    name,
    limitAtomic,
    spentAtomic: '0',
    settledAtomic: '0',
    approvedAtomic: '0',
    reservedAtomic: '0',
    revoked: false,
    hint,
  });
}

export type BuyerApiKeyQuote = Omit<BuyerKeyReservation, 'id' | 'keyId'>;
export type ConfirmKeyCharge = (
  reservation: BuyerApiKeyQuote,
  scope: BuyerKeyScope,
  signal: AbortSignal,
  earlierRun?: boolean,
) => Promise<
  string | { approvedAtomic: string } | ForgottenQuestion | undefined
>;
export async function provenKeyCharge(
  prove: ConfirmKeyCharge,
  item: BuyerKeyReservation,
  scope: BuyerKeyScope,
  deadline: AbortSignal,
  earlierRun: boolean,
) {
  const { SETTLED, APPROVED } = BUYER_KEY_CHARGE;
  const { maxAtomic } = item;
  if (maxAtomic === '0') return { charge: maxAtomic, kind: SETTLED };
  const proven = await bounded(
    prove(item, scope, deadline, earlierRun),
    deadline,
  ).catch(() => undefined);
  if (proven === undefined) return undefined;
  return typeof proven === 'string'
    ? { charge: proven, kind: SETTLED }
    : {
        charge: 'approvedAtomic' in proven ? proven.approvedAtomic : maxAtomic,
        kind: APPROVED,
      };
}
export function keysSnapshot(
  state: BuyerKeyState,
  inReview: boolean,
  stopped: boolean,
): BuyerApiKeysSnapshot {
  return {
    version: BUYER_API_KEYS.VERSION,
    scope: structuredClone(state.scope),
    keys: state.keys.map(({ digest: _digest, ...key }) => structuredClone(key)),
    blocked: stopped || inReview,
    ...(stopped && { stopped }),
  };
}

export class BuyerKeyLimitError extends BuyerApiKeyError {
  constructor(readonly returned: Promise<void> | undefined) {
    super(BUYER_KEY_CODES.LIMIT);
  }
}

function signal() {
  let send = () => {};
  const sent = new Promise<void>((resolve) => {
    send = resolve;
  });
  return { send, sent };
}

export class ActiveKeyQuestions extends Map<string, AbortController> {
  private next = signal();
  override delete(id: string) {
    const ended = super.delete(id);
    if (ended) {
      this.next.send();
      this.next = signal();
    }
    return ended;
  }
  returning(
    key: BuyerApiKeySummary,
    pending: readonly BuyerKeyReservation[],
    wanted = '0',
  ) {
    const held = pending
      .filter((item) => item.keyId === key.id && this.has(item.id))
      .reduce((sum, item) => sum + BigInt(item.maxAtomic), 0n);
    const others = BigInt(key.spentAtomic) + BigInt(key.reservedAtomic) - held;
    return held > 0n && others + BigInt(wanted) <= BigInt(key.limitAtomic)
      ? this.next.sent
      : undefined;
  }
}

export type KeyExecutionRelease = Required<
  Pick<
    BuyerKeyState['pending'][number],
    'executionDigest' | 'requestId' | 'sellerNodeId' | 'keyId' | 'maxAtomic'
  >
>;

export function checkKeyRelease(
  state: BuyerKeyState,
  id: string,
  expected: KeyExecutionRelease | undefined,
  active: boolean,
) {
  if (!active) return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
  if (!expected) return;
  const row = state.pending.find((item) => item.id === id);
  if (
    !row?.executionDigest ||
    row.executionDigest !== expected.executionDigest ||
    row.requestId !== expected.requestId ||
    row.sellerNodeId !== expected.sellerNodeId ||
    row.keyId !== expected.keyId ||
    row.maxAtomic !== expected.maxAtomic
  )
    return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
}
