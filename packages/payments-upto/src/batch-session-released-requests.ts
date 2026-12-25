import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { controlHex } from '@gyblos/protocol/control-validation';
import { PAYMENT_SESSION, sessionFail } from '@gyblos/protocol/payment-session';

import {
  compactRecord,
  parseArchive,
  renewalFull,
} from './batch-session-archive';
import {
  clearDoubt,
  foldedField,
  foldQuestions,
} from './batch-session-questions';
import type { BatchRecord } from './batch-session-types';
import { BATCH_QUESTION_STATE, BATCH_RENEWAL_STATE } from './constants';

export const requestsKey = (value: unknown) =>
  ['releasedRequests', 'folded', 'archive'].filter(
    (key) => !!value && typeof value === 'object' && Object.hasOwn(value, key),
  );

export function requestsField(
  row: Record<string, unknown>,
  requests: BatchRecord['requests'],
) {
  return {
    ...(Object.hasOwn(row, 'releasedRequests') && {
      releasedRequests: parseReleasedRequests(row.releasedRequests, requests),
    }),
    ...foldedField(row),
    ...parseArchive(row),
  };
}

export function releaseRequest(
  state: BatchRecord,
  request: BatchRecord['requests'][string],
) {
  state.releasedRequests ??= {};
  state.releasedRequests[request.requestId] = request.requestDigest;
  delete state.requests[request.requestId];
  if (state.blocks) delete state.blocks[request.requestId];
}

function heldRequests({
  requests,
  releasedRequests = {},
}: Pick<BatchRecord, 'requests' | 'releasedRequests'>) {
  return Object.keys(requests).length + Object.keys(releasedRequests).length;
}

export function requestLimitReached(record: BatchRecord) {
  return (
    heldRequests(record) + (record.folded?.count ?? 0) >=
    BATCH_SESSION_DEFAULTS.maxChannelRequests
  );
}

export function earlierLimitReached(record: BatchRecord) {
  return (
    !record.folded &&
    heldRequests(record) === BATCH_SESSION_DEFAULTS.maxRequests
  );
}

export function makeRoom(
  state: BatchRecord,
  requestId: string,
  awaited: readonly string[] | undefined,
) {
  clearDoubt(state, requestId, awaited);
  if (heldRequests(state) < BATCH_SESSION_DEFAULTS.maxRequests) return;
  const { keepWhole, keepReleased } = BATCH_QUESTION_STATE;
  if (renewalFull(state))
    compactRecord(state, keepWhole, BATCH_RENEWAL_STATE.keepClosed, awaited);
  else foldQuestions(state, state, keepWhole, awaited);
  const released = Object.entries(state.releasedRequests ?? {});
  const dropped = Math.max(0, released.length - keepReleased);
  if (!dropped) return;
  state.releasedRequests = Object.fromEntries(released.slice(dropped));
  state.folded ??= { count: 0, atomic: '0', rows: '' };
  state.folded.count += dropped;
}

function parseReleasedRequests(
  value: unknown,
  requests: BatchRecord['requests'],
): NonNullable<BatchRecord['releasedRequests']> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length > BATCH_SESSION_DEFAULTS.maxRequests
  )
    sessionFail();
  const parsed: NonNullable<BatchRecord['releasedRequests']> = {};
  const digests = new Set<string>();
  for (const [key, raw] of Object.entries(value)) {
    const requestId = controlHex(key, PAYMENT_SESSION.requestIdBytes);
    const requestDigest = controlHex(raw, PAYMENT_SESSION.digestBytes);
    if (
      key !== requestId ||
      Object.hasOwn(requests, requestId) ||
      Object.values(requests).some(
        (request) => request.requestDigest === requestDigest,
      ) ||
      digests.has(requestDigest)
    )
      sessionFail();
    digests.add(requestDigest);
    parsed[requestId] = requestDigest;
  }
  if (
    Object.keys(requests).length + Object.keys(parsed).length >
    BATCH_SESSION_DEFAULTS.maxRequests
  )
    sessionFail();
  return parsed;
}
