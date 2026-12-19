import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'a seller that sets thinking = enable_thinking sends the top-level switch to its engine on the free route, and no template switch',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.FREE,
        CLI_E2E_PRICES.LOW,
        CLI_E2E.sellerLamports,
        contractCompletion('ok'),
        { thinking: 'enable_thinking' },
      );
      const buyer = await host.buyer([seller], (config) => {
        config.request.maxAtomic = '0';
      });
      await buyer.start();
      const response = await fetch(`${buyer.url}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
          'content-type': 'application/json',
        },
        signal: AbortSignal.timeout(CLI_E2E.stepMs),
        body: JSON.stringify({
          model: CLI_E2E_MODEL,
          messages: [{ role: 'user', content: 'synthetic question' }],
          max_tokens: 16,
          stream: false,
        }),
      });
      assert.equal(response.status, 200, await response.text());
      const bodies = seller.engine.seen
        .filter((seen) => seen.url === '/v1/chat/completions')
        .map((seen) => JSON.parse(seen.body) as Record<string, unknown>);
      assert.ok(
        bodies.some((body) =>
          JSON.stringify(body).includes('synthetic question'),
        ),
      );
      for (const body of bodies) {
        assert.equal(body.enable_thinking, false);
        assert.equal('chat_template_kwargs' in body, false);
      }
    } finally {
      await host.close();
    }
  },
);
