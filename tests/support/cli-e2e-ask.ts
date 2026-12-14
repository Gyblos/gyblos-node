import assert from 'node:assert/strict';

import { ROUTES } from '@gyblos/config';
import { BUYER_API, type BuyerSellerChoice } from '@gyblos/protocol/buyer-api';

import { CLI_E2E } from './cli-e2e-constants';
import { cliE2eReply } from './cli-e2e-reply';

async function policyId(url: string, authorization: string) {
  const response = await fetch(url + BUYER_API.STATUS_PATH, {
    headers: { authorization },
  });
  const status: unknown = await response.json();
  assert.ok(
    typeof status === 'object' &&
      status !== null &&
      'policyId' in status &&
      typeof status.policyId === 'string',
  );
  return status.policyId;
}

export async function cliE2eAsk(
  url: string,
  authorization: string,
  model: string,
  content: string,
  choice?: BuyerSellerChoice,
) {
  const response = await fetch(
    url + (choice ? BUYER_API.CHANNEL_CHAT_PATH : ROUTES.inference),
    {
      method: 'POST',
      signal: AbortSignal.timeout(CLI_E2E.stepMs),
      headers: {
        authorization,
        'content-type': 'application/json',
        ...(choice && {
          'if-match': `"${await policyId(url, authorization)}"`,
        }),
      },
      body: JSON.stringify({
        ...(choice && { [BUYER_API.SELLER_CHOICE_FIELD]: choice }),
        model,
        messages: [{ role: 'user', content }],
        max_tokens: 16,
        stream: false,
      }),
    },
  );
  return cliE2eReply({
    status: response.status,
    text: await response.text(),
  });
}
