import type { IncomingMessage } from 'node:http';

import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

export function hasEmptyBody(request: IncomingMessage) {
  return (
    request.headers['transfer-encoding'] === undefined &&
    Number(request.headers['content-length'] ?? 0) === 0
  );
}

export function matchesPolicy(
  request: IncomingMessage,
  policy: BuyerApiPolicy,
) {
  return request.headers['if-match'] === '"' + policy.policyId + '"';
}
