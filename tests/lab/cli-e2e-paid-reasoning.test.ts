import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MODEL_IDS } from '@gyblos/protocol/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_CONTEXT_TOKENS,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eReply } from '../support/cli-e2e-reply';
import { CONTRACT_TEXT } from '../support/engine-contract';
import {
  chunk,
  COMPLETE,
  FAKE_OPENAI_MODEL,
  type Completion,
} from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 1_000_000n;
const MODEL = MODEL_IDS.GEMMA_4_26B;
const THOUGHT = 'synthetic thought';
const thinks: Completion = (response) => {
  response
    .writeHead(200, { 'content-type': 'text/event-stream' })
    .end(chunk('', { reasoning_content: THOUGHT }) + COMPLETE);
};
const sellerConfig = (indexUrl: string, engineUrl: string) =>
  [
    'version = 1',
    '[node]',
    'network = "mainnet"',
    '[discovery]',
    'publish = true',
    `url = "${indexUrl}"`,
    '[[offers]]',
    `model = "${MODEL}"`,
    'reasoning = ["off", "high"]',
    `engine = { kind = "openai", url = "${engineUrl}", upstream_model = "${FAKE_OPENAI_MODEL}", context_tokens = ${CLI_E2E_CONTEXT_TOKENS}, thinking = "enable_thinking" }`,
    'price = { input_per_mtok = "1", output_per_mtok = "2", currency = "USDC" }',
    '',
  ].join('\n');

void test(
  'questions with reasoning keep using a channel that was already charged, at the default maximum of one deposit',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        thinks,
        { config: sellerConfig },
      );
      const buyer = await host.buyer([paid], ({ request }) => {
        request.selection = { ...request.selection, modelId: MODEL };
        request.maxAtomic = String(DEPOSIT);
      });
      const funded = await buyer.balance();
      await buyer.start();
      const ask = async (effort: string) => {
        const response = await fetch(`${buyer.url}/v1/chat/completions`, {
          method: 'POST',
          signal: AbortSignal.timeout(CLI_E2E.stepMs),
          headers: {
            authorization: `Bearer ${await buyer.token()}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: MODEL,
            reasoning_effort: effort,
            messages: [{ role: 'user', content: 'synthetic question' }],
          }),
        });
        const text = await response.text();
        const reply = cliE2eReply({ status: response.status, text });
        assert.equal(reply.content, CONTRACT_TEXT.join(''), text);
        assert.equal(text.includes(THOUGHT), effort !== 'none');
        return reply.payment;
      };
      const first = await ask('high');
      assert.equal(first?.depositAtomic, String(DEPOSIT));
      let charged = BigInt(first.approvedAtomic);
      assert.ok(charged > 0n);
      const [opened] = await buyer.pool();
      const channelId = opened?.stored?.snapshot?.channelId;
      assert.ok(channelId);
      const sent = host.chain.sent().length;
      for (const effort of ['high', 'xhigh', 'none', 'high']) {
        const payment = await ask(effort);
        assert.ok(payment);
        assert.equal(payment.continuation, undefined);
        charged += BigInt(payment.approvedAtomic);
      }
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.stored?.snapshot?.channelId, channelId);
      assert.equal(
        pool[0]!.stored?.snapshot?.cumulativeAtomic,
        String(charged),
      );
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      assert.equal(host.chain.sent().length, sent);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
