import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import * as retiring from '@gyblos/buyer/session-retirement';
import { chargeV2 } from '@gyblos/core/pricing-v2';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { SELLER_CHANNEL_DIAGNOSTICS } from '@gyblos/node/constants';
import { startSellerSessions } from '@gyblos/node/seller-sessions';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import { CONTROL_METERING_MODES } from '@gyblos/protocol/constants';
import {
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
} from '@gyblos/runtime/constants';
import type {
  DiagnosticRecord,
  DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import { blockProduct } from './support/batch-block-product';
import {
  DECLARED_MODEL,
  DECLARED_SELECTION,
  declaredSeller,
  inputFor,
  PRICES,
} from './support/batch-declared-seller';
import * as openai from './support/fake-openai';

const ANSWER = 'The file is ready. ';
const THOUGHT =
  'First I read the project, then I decide what to write. '.repeat(20);
const INPUT_TOKENS = 9;

interface Reported {
  completion_tokens: number;
  completion_tokens_details?: { reasoning_tokens: number };
  total_tokens?: number;
}

interface SaleOptions {
  thought?: string;
  text?: string;
  diagnostics?: DiagnosticSink;
}

const usage = (reported: Reported) =>
  openai.sse({
    object: 'chat.completion.chunk',
    model: openai.FAKE_OPENAI_MODEL,
    choices: [],
    usage: {
      prompt_tokens: INPUT_TOKENS,
      total_tokens: INPUT_TOKENS + reported.completion_tokens,
      ...reported,
    },
  });

async function sale(
  t: TestContext,
  reported: Reported,
  { thought = THOUGHT, text = ANSWER, diagnostics }: SaleOptions = {},
) {
  const server = await openai.startFakeOpenAi((response) => {
    response.writeHead(200, {
      ...openai.HEADERS,
      'content-type': 'text/event-stream',
    });
    if (thought)
      response.write(
        openai.chunk('', { content: null, reasoning_content: thought }),
      );
    response.end(
      openai.chunk(text) + openai.finish() + usage(reported) + openai.DONE,
    );
  });
  t.after(() => server.close());
  const engine = createOpenAiEngine({
    base: server.base,
    model: openai.FAKE_OPENAI_MODEL,
    contextTokens: 32_768,
    recountable: false,
    thinking: 'enable_thinking',
  });
  const state: retiring.RetirementState = {};
  const marks: string[] = [];
  const { onOverbilled } = retiring.overbilledPort(state);
  const product = await blockProduct({
    declared: true,
    blocks: false,
    depositAtomic: '20000',
    offer(offers) {
      declaredSeller(1)(offers);
      offers.live.engine = {
        ...offers.live.engine,
        generate: engine.generate,
      };
    },
    onOverbilled: (nodeId, kind) => {
      marks.push(kind);
      onOverbilled(nodeId, kind);
    },
  });
  t.after(product.close);
  const { terms, seller, now } = product.f;
  t.mock.method(seller(), 'dispose', async () => {});
  const host = await startSellerSessions({
    buyerNodeId: terms.buyerNodeId,
    owner: terms.owner,
    nodeId: terms.sellerNodeId,
    description: terms,
    backend: {
      inspect: async () => ({
        terms,
        snapshot: seller().snapshot(),
        pending: false,
        recoverable: false,
        lastActivity: 0,
      }),
      create: async () => seller(),
    },
    offers: () => [product.offers.live],
    now,
    diagnostics,
  });
  t.after(host.close);
  product.service.exchange = host.service.exchange;
  let paid = 0n;
  return {
    marks,
    stopped: () => retiring.stoppedSellers(state),
    async ask(index: number) {
      const quote = await product.offers.quote(index, {
        meteringMode: CONTROL_METERING_MODES.DECLARED,
        selection: DECLARED_SELECTION,
        model: DECLARED_MODEL,
        prices: PRICES,
        maxTokens: 1000,
        maxAtomic: '2000',
      });
      const answer = await product.buyer.execute(
        quote,
        inputFor(1000)(product.offers),
      );
      const { cumulativeAtomic } = product.f.buyer.snapshot();
      assert.equal(seller().snapshot().cumulativeAtomic, cumulativeAtomic);
      const charged = BigInt(cumulativeAtomic) - paid;
      paid = BigInt(cumulativeAtomic);
      return { answer, charged };
    },
  };
}

const bill = (output: number) =>
  chargeV2({ input: INPUT_TOKENS, output }, PRICES);

void test('three answers of a model that always thinks do not stop its seller, and both sides agree on the bill', async (t) => {
  const seller = await sale(t, { completion_tokens: 304 });
  for (const index of [1, 2, 3]) {
    const { answer, charged } = await seller.ask(index);
    assert.equal(answer.text, ANSWER);
    assert.equal('reasoning' in answer, false);
    assert.equal(charged, bill(answer.usage.outputTokens));
  }
  assert.deepEqual([seller.stopped(), seller.marks], [[], []]);
});

void test('reasoning the provider reports but the seller drops is not billed', async (t) => {
  const seller = await sale(t, {
    completion_tokens: 304,
    completion_tokens_details: { reasoning_tokens: 300 },
  });
  const { answer, charged } = await seller.ask(1);
  assert.equal(answer.usage.reasoningTokens, undefined);
  assert.equal(charged, bill(4));
  assert.deepEqual(seller.marks, []);
});

const NUMBERS = '4821,907,33.18,60412\n'.repeat(20);

void test('a dense answer costs the same with and without hidden reasoning', async (t) => {
  const visible = 260;
  for (const hidden of [0, 700]) {
    const seller = await sale(
      t,
      {
        completion_tokens: visible + hidden,
        completion_tokens_details: { reasoning_tokens: hidden },
      },
      { text: NUMBERS },
    );
    assert.equal((await seller.ask(1)).charged, bill(visible));
  }
});

void test('reasoning a provider adds outside its output count is not taken off the bill', async (t) => {
  const records: DiagnosticRecord[] = [];
  const seller = await sale(
    t,
    {
      completion_tokens: 5,
      completion_tokens_details: { reasoning_tokens: 3 },
      total_tokens: INPUT_TOKENS + 5 + 3,
    },
    { diagnostics: (record) => records.push(record) },
  );
  assert.equal((await seller.ask(1)).charged, bill(5));
  assert.deepEqual(records, []);
});

for (const [what, reported] of [
  ['reports no reasoning', { completion_tokens: 5 }],
  [
    'reports zero reasoning tokens',
    {
      completion_tokens: 5,
      completion_tokens_details: { reasoning_tokens: 0 },
    },
  ],
] as const)
  void test(`a model that respects off and ${what} is billed its own count, and leaves no record`, async (t) => {
    const records: DiagnosticRecord[] = [];
    const seller = await sale(t, reported, {
      thought: '',
      diagnostics: (record) => records.push(record),
    });
    assert.equal((await seller.ask(1)).charged, bill(5));
    assert.deepEqual([seller.marks, records], [[], []]);
  });

void test('the seller records once per channel that it left undelivered output out of the bill, without content', async (t) => {
  const records: DiagnosticRecord[] = [];
  const seller = await sale(
    t,
    { completion_tokens: 304 },
    { diagnostics: (record) => records.push(record) },
  );
  await seller.ask(1);
  await seller.ask(2);
  assert.deepEqual(
    records.map(({ component, operation, code, level, outcome }) => ({
      component,
      operation,
      code,
      level,
      outcome,
    })),
    [
      {
        component: SELLER_CHANNEL_DIAGNOSTICS.component,
        operation: BATCH_METHODS.EXECUTE,
        code: SELLER_CHANNEL_DIAGNOSTICS.undeliveredUnbilledCode,
        level: DIAGNOSTIC_LEVELS.WARN,
        outcome: DIAGNOSTIC_OUTCOMES.SUCCESS,
      },
    ],
  );
  assert.doesNotMatch(JSON.stringify(records), /project|file/);
});

void test('a diagnostic sink that throws does not change the answer or the bill', async (t) => {
  const seller = await sale(
    t,
    {
      completion_tokens: 304,
      completion_tokens_details: { reasoning_tokens: 300 },
    },
    {
      diagnostics: () => {
        throw new Error('sink unavailable');
      },
    },
  );
  const { answer, charged } = await seller.ask(1);
  assert.equal(answer.text, ANSWER);
  assert.equal(charged, bill(4));
});
