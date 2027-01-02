import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  BUYER_KEY_CHARGE,
  buyerKeyFail,
  keyObject,
  type BuyerKeyCharge,
} from '@gyblos/protocol/buyer-api-keys';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import {
  controlAtomic,
  controlHex,
  controlInteger,
} from '@gyblos/protocol/control-validation';
import type { FreeExecutionResult } from '@gyblos/protocol/free-execution';
import type { SessionDeclineProof } from '@gyblos/protocol/session-blocks';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

import type { BuyerKeyState, KeyExecutionRelease } from './buyer-api-key-state';
import { BUYER_API_KEY_STORAGE } from './constants';
import {
  takeDeliveredApproval,
  type ManagedDeliveryFailure,
} from './managed-delivery';
import { sessionApproval, type SessionApproval } from './session-accounting';

export interface ManagedEvidence extends Pick<
  FreeExecutionResult,
  'finishReason' | 'usage'
> {
  bindingDigest: string;
  session: SessionApproval;
}
export interface ManagedReceipt extends ManagedEvidence {
  keyId: string;
  requestId: string;
  maxAtomic: string;
}
export interface ManagedRelease {
  keyId: string;
  requestId: string;
  bindingDigest: string;
  executionDigest: string;
}
type ManagedCompletion = ManagedEvidence | ManagedDeliveryFailure;
export type ManagedOutcome = ManagedCompletion | Omit<ManagedRelease, 'keyId'>;
export type KeyCharge<Evidence extends ManagedOutcome = ManagedCompletion> = [
  charge: string,
  kind: BuyerKeyCharge,
  evidence?: Evidence,
];
export interface ManagedAttempt {
  requestId: string;
  bindingDigest: string;
  signal: AbortSignal;
}

const confirmedReleases = new WeakSet<KeyExecutionRelease>();

export function confirmedWindowRelease(
  ref: KeyExecutionRelease,
  proof: Pick<SessionDeclineProof, 'absentRequestId' | 'releasedDigest'>,
) {
  if (
    ref.requestId !== proof.absentRequestId ||
    ref.executionDigest !== proof.releasedDigest
  )
    return buyerKeyFail();
  confirmedReleases.add(Object.freeze(ref));
  return ref;
}

export function releaseEvidence(
  ref?: KeyExecutionRelease,
  managed?: ManagedAttempt,
) {
  if (
    !ref ||
    !managed ||
    (!confirmedReleases.delete(ref) && !managed.signal.aborted)
  )
    return;
  return {
    requestId: managed.requestId,
    bindingDigest: managed.bindingDigest,
    executionDigest: ref.executionDigest,
  };
}

function parseUsage(value: unknown) {
  const data = keyObject(value, [
    'inputTokens',
    'outputTokens',
    ...['reasoningTokens', 'cachedInputTokens'].filter(
      (key) => value && typeof value === 'object' && Object.hasOwn(value, key),
    ),
  ]);
  const inputTokens = controlInteger(data.inputTokens);
  const outputTokens = controlInteger(data.outputTokens);
  return {
    inputTokens,
    outputTokens,
    ...(data.reasoningTokens !== undefined && {
      reasoningTokens: controlInteger(data.reasoningTokens, 0, outputTokens),
    }),
    ...(data.cachedInputTokens !== undefined && {
      cachedInputTokens: controlInteger(data.cachedInputTokens, 0, inputTokens),
    }),
  };
}

function parseReceipt(value: unknown): ManagedReceipt {
  const {
    keyId,
    requestId,
    maxAtomic,
    bindingDigest,
    session,
    usage,
    finishReason,
  } = keyObject(value, [
    'keyId',
    'requestId',
    'maxAtomic',
    'bindingDigest',
    'session',
    'usage',
    'finishReason',
  ]);
  const approval = sessionApproval(session);
  const maximum = controlAtomic(maxAtomic);
  if (
    typeof keyId !== 'string' ||
    !BUYER_API.POLICY_PATTERN.test(keyId) ||
    typeof requestId !== 'string' ||
    !BUYER_API.POLICY_PATTERN.test(requestId) ||
    maximum === '0' ||
    BigInt(approval.approvedAtomic) > BigInt(maximum) ||
    (finishReason !== ENGINE_DONE_REASONS.STOP &&
      finishReason !== ENGINE_DONE_REASONS.LENGTH &&
      finishReason !== TOOL_CALLS_DONE)
  )
    return buyerKeyFail();
  return {
    keyId,
    requestId,
    maxAtomic: maximum,
    bindingDigest: controlHex(bindingDigest),
    session: approval,
    usage: parseUsage(usage),
    finishReason,
  };
}
function parseRelease(value: unknown): ManagedRelease {
  const { keyId, requestId, bindingDigest, executionDigest } = keyObject(
    value,
    ['keyId', 'requestId', 'bindingDigest', 'executionDigest'],
  );
  if (
    typeof keyId !== 'string' ||
    !BUYER_API.POLICY_PATTERN.test(keyId) ||
    typeof requestId !== 'string' ||
    !BUYER_API.POLICY_PATTERN.test(requestId)
  )
    return buyerKeyFail();
  return {
    keyId,
    requestId,
    bindingDigest: controlHex(bindingDigest),
    executionDigest: controlHex(executionDigest),
  };
}
function readRows<T>(value: unknown, parse: (item: unknown) => T) {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > BUYER_API_KEY_STORAGE.MAX_RECEIPTS
  )
    return buyerKeyFail();
  return value.map(parse);
}
export function readManagedRecords(
  row: Record<string, unknown>,
  keys: BuyerKeyState['keys'],
  pending: BuyerKeyState['pending'],
) {
  const managedReceipts = readRows(row.managedReceipts, parseReceipt);
  const managedReleases = readRows(row.managedReleases, parseRelease);
  const managed = pending.flatMap((item) =>
    item.managedRequestId ? [item.keyId + '/' + item.managedRequestId] : [],
  );
  for (const item of [...managedReceipts, ...managedReleases]) {
    if (!keys.some((key) => key.id === item.keyId)) return buyerKeyFail();
    managed.push(item.keyId + '/' + item.requestId);
  }
  if (new Set(managed).size !== managed.length) return buyerKeyFail();
  return {
    ...(managedReceipts.length && { managedReceipts }),
    ...(managedReleases.length && { managedReleases }),
  };
}
export function findManaged<T extends ManagedReceipt | ManagedRelease>(
  rows: T[] | undefined,
  keyId: string,
  requestId: string,
) {
  return structuredClone(
    rows?.find((row) => row.keyId === keyId && row.requestId === requestId),
  );
}
export function withManagedReceipt(
  state: BuyerKeyState,
  pending: BuyerKeyState['pending'][number],
  charge: string,
  kind: BuyerKeyCharge,
  evidence?: ManagedOutcome,
) {
  if (!evidence) return {};
  if ('failure' in evidence)
    evidence = takeDeliveredApproval(pending, evidence);
  if ('requestId' in evidence) {
    if (
      charge !== '0' ||
      kind !== BUYER_KEY_CHARGE.SETTLED ||
      !pending.executionDigest ||
      pending.executionDigest !== evidence.executionDigest ||
      pending.managedRequestId !== evidence.requestId
    )
      return buyerKeyFail();
    const release = parseRelease({ ...evidence, keyId: pending.keyId });
    return {
      managedReleases: [...(state.managedReleases ?? []), release].slice(
        -BUYER_API_KEY_STORAGE.MAX_RECEIPTS,
      ),
    };
  }
  if (
    kind !== BUYER_KEY_CHARGE.APPROVED ||
    !pending.managedRequestId ||
    charge !== evidence.session.approvedAtomic ||
    (evidence.session.continuation &&
      evidence.session.continuation.sellerNodeId !== pending.sellerNodeId)
  )
    return buyerKeyFail();
  const receipt = parseReceipt({
    ...evidence,
    keyId: pending.keyId,
    requestId: pending.managedRequestId,
    maxAtomic: pending.maxAtomic,
  });
  return {
    managedReceipts: [...(state.managedReceipts ?? []), receipt].slice(
      -BUYER_API_KEY_STORAGE.MAX_RECEIPTS,
    ),
  };
}
