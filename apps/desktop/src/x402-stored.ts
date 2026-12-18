import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { DESKTOP_X402 } from './x402/constants';

function currentPolicy(input: unknown) {
  if (!input || typeof input !== 'object') return input;
  const policy = input as Record<string, unknown>;
  return policy.version === DESKTOP_X402.LEGACY_BUYER_POLICY_VERSION
    ? { ...policy, version: BUYER_API.VERSION }
    : input;
}
function currentRecord(input: unknown) {
  if (!input || typeof input !== 'object') return input;
  const record = input as Record<string, unknown>;
  return { ...record, policy: currentPolicy(record.policy) };
}
export function storedSummary(input: unknown) {
  if (!input || typeof input !== 'object') return input;
  const summary = input as Record<string, unknown>;
  return {
    ...summary,
    policy: currentPolicy(summary.policy),
    records: Array.isArray(summary.records)
      ? summary.records.map(currentRecord)
      : summary.records,
  };
}
