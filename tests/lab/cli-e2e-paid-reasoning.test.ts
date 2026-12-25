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

const STREAMS = [
  {
    route: '/v1/chat/completions',
    body: {
      messages: [{ role: 'user', content: 'synthetic question' }],
      reasoning_effort: 'high',
    },
    thought: /"reasoning":"([^"]*)"/g,
    answer: /"content":"([^"]*)"/g,
    end: /data: \[DONE\]\n\n$/,
  },
  {
    route: '/v1/messages',
    body: {
      messages: [{ role: 'user', content: 'synthetic question' }],
      max_tokens: 64,
      output_config: { effort: 'high' },
    },
    thought: /"type":"thinking_delta","thinking":"([^"]*)"/g,
    answer: /"type":"text_delta","text":"([^"]*)"/g,
    end: /data: \{"type":"message_stop"\}\n\n$/,
  },
  {
    route: '/v1/responses',
    body: { input: 'synthetic question', reasoning: { effort: 'high' } },
    thought:
      /"type":"response\.reasoning_summary_text\.delta"[^}]*"delta":"([^"]*)"/g,
    answer: /"type":"response\.output_text\.delta"[^}]*"delta":"([^"]*)"/g,
    end: /event: response\.completed\ndata: [^\n]*\n\n$/,
  },
];

void test(
  'a streamed paid answer keeps its reasoning apart, ends without an error and costs the same as a whole one',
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
      await buyer.start();
      const charged = async () => {
        const pool = await buyer.pool();
        assert.ok(pool.length <= 1);
        const snapshot = pool[0]?.stored?.snapshot;
        assert.equal(snapshot?.reservedAtomic ?? '0', '0');
        return BigInt(snapshot?.cumulativeAtomic ?? 0);
      };
      const ask = async (route: string, body: object) => {
        const before = await charged();
        const response = await fetch(buyer.url + route, {
          method: 'POST',
          signal: AbortSignal.timeout(CLI_E2E.stepMs),
          headers: {
            authorization: `Bearer ${await buyer.token()}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ model: MODEL, ...body }),
        });
        const text = await response.text();
        assert.equal(response.status, 200, text);
        return { text, cost: (await charged()) - before };
      };
      const joined = (text: string, pattern: RegExp) =>
        [...text.matchAll(pattern)].map((match) => match[1]).join('');
      for (const { route, body, thought, answer, end } of STREAMS) {
        const whole = await ask(route, body);
        const { text, cost } = await ask(route, { ...body, stream: true });
        assert.equal(joined(text, thought), THOUGHT, text);
        assert.equal(joined(text, answer), CONTRACT_TEXT.join(''), text);
        assert.doesNotMatch(text, /event: error|"error":\{|FREE_BUYER_/);
        assert.match(text, end);
        assert.ok(cost > 0n);
        assert.equal(cost, whole.cost);
      }
      assert.equal(paid.generations(), STREAMS.length * 2);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
