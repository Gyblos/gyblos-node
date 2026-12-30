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
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

import type { BuyerKeyState } from './buyer-api-key-state';
import { BUYER_API_KEY_STORAGE } from './constants';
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
export function readManagedReceipts(value: unknown) {
  if (
    !Array.isArray(value) ||
    value.length > BUYER_API_KEY_STORAGE.MAX_RECEIPTS
  )
    return buyerKeyFail();
  return value.map(parseReceipt);
}
export function findReceipt(
  { managedReceipts }: BuyerKeyState,
  keyId: string,
  requestId: string,
) {
  return structuredClone(
    managedReceipts?.find(
      (row) => row.keyId === keyId && row.requestId === requestId,
    ),
  );
}
export function withManagedReceipt(
  state: BuyerKeyState,
  pending: BuyerKeyState['pending'][number],
  charge: string,
  kind: BuyerKeyCharge,
  evidence?: ManagedEvidence,
) {
  if (!evidence) return {};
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
