import assert from 'node:assert/strict';

import {
  BUYER_API,
  parseBuyerApiPolicy,
  parsePaidChannelEligibility,
  type PaidChannelEligibility,
} from '@gyblos/protocol/buyer-api';

export async function probeChannelEligibility(
  host: { buyer(): { url: string } },
  owner: (url: URL, init?: RequestInit) => Promise<Response>,
  terms: { sellerNodeId: string; owner: string },
  picker = false,
): Promise<PaidChannelEligibility> {
  const policy = parseBuyerApiPolicy(
    await (
      await owner(new URL(BUYER_API.STATUS_PATH, host.buyer().url))
    ).json(),
  );
  const checked = await owner(
    new URL(BUYER_API.CHANNEL_ELIGIBILITY_PATH, host.buyer().url),
    {
      method: 'POST',
      headers: {
        ...(picker && {
          [BUYER_API.CHANNEL_PICKER_HEADER]: BUYER_API.CHANNEL_PICKER_VALUE,
        }),
        'content-type': 'application/json',
        'if-match': '"' + policy.policyId + '"',
      },
      body: JSON.stringify({
        nodeId: terms.sellerNodeId,
        owner: terms.owner,
        modelId: policy.model,
        variant: null,
        quantization: null,
        contextTokens: 2048,
        expiresAt: Date.now() + 60000,
        inputAtomicPerMtok: '1',
        outputAtomicPerMtok: '1',
      }),
    },
  );
  assert.equal(checked.status, 200, await checked.clone().text());
  return parsePaidChannelEligibility(await checked.json());
}
