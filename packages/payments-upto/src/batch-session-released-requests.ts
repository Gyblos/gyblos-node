import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { controlHex } from '@gyblos/protocol/control-validation';
import { PAYMENT_SESSION, sessionFail } from '@gyblos/protocol/payment-session';

import type { BatchRecord } from './batch-session-types';

export const requestsKey = (value: unknown) =>
  !!value &&
  typeof value === 'object' &&
  Object.hasOwn(value, 'releasedRequests')
    ? ['releasedRequests']
    : [];

export function requestsField(
  row: Record<string, unknown>,
  requests: BatchRecord['requests'],
) {
  return Object.hasOwn(row, 'releasedRequests')
    ? {
        releasedRequests: parseReleasedRequests(row.releasedRequests, requests),
      }
    : {};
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
