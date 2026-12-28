import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { reserveApiKey } from '@gyblos/buyer/api-key-execution';
import {
  createBuyerApiKeys,
  type BuyerApiKeyOperation,
} from '@gyblos/node/buyer-api-keys';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';

import { multisellerLoopback } from './support/multiseller-session';

const STEPS = {
  ALLOCATED: 'the channel is chosen',
  BEGUN: 'the question is written down',
  CONNECTING: 'the seller is being connected',
  SENDING: 'the question leaves',
} as const;
type Step = (typeof STEPS)[keyof typeof STEPS];

async function keyedBuyer(t: TestContext) {
  const f = await multisellerLoopback();
  t.after(() => f.close());
  let stored: string | undefined;
  const keys = await createBuyerApiKeys({
    scope: {
      network: f.a.terms.network,
      mint: f.a.terms.mint,
      payer: f.a.terms.buyer,
    },
    files: {
      read: async () => stored,
      write: async (value: string) => {
        stored = value;
      },
    },
  });
  t.after(() => keys.close());
  const key = await keys.create('Synthetic tool', '5000');
  const operations = new Map<string, BuyerApiKeyOperation>();
  let cut: { step: Step; controller: AbortController } | undefined;
  const reached = (step: Step) => {
    if (cut?.step === step) cut.controller.abort();
  };
  const buyer = createBuyerSessionPool({
    ...f.options,
    openingSupportsBlocks: false,
    unresolved: async () => (await keys.snapshot()).blocked,
    unsentRelease: (id) => operations.get(id)?.releaseUnsent,
    authorizeRequest: async (quote, signal) => {
      const operation = operations.get(quote.offer.requestId);
      await reserveApiKey(operation, quote, signal);
      return operation?.releaseUnsent;
    },
    endpoint: {
      ...f.options.endpoint,
      connect: async (...args) => {
        reached(STEPS.CONNECTING);
        return f.options.endpoint.connect(...args);
      },
    },
    transport: {
      beforeDispatch: ({ method }) => {
        if (method === BATCH_METHODS.EXECUTE) reached(STEPS.SENDING);
      },
    },
    pool: async () => {
      const pool = await f.options.pool();
      return {
        ...pool,
        allocate: async (terms) => {
          const entry = await pool.allocate(terms);
          reached(STEPS.ALLOCATED);
          return entry;
        },
        begin: async (...args) => {
          await pool.begin(...args);
          reached(STEPS.BEGUN);
        },
      };
    },
  });
  t.after(() => buyer.close());
  const offer = f.offers[0]!;
  return {
    offer,
    amounts: async () => {
      const { blocked, keys: listed } = await keys.snapshot();
      const { reservedAtomic, spentAtomic } = listed[0]!;
      return { blocked, reservedAtomic, spentAtomic };
    },
    async ask(number: number, step?: Step) {
      const quote = await offer.quote(number);
      const operation = keys.operation(key.id);
      operations.set(quote.offer.requestId, operation);
      const controller = new AbortController();
      cut = step && { step, controller };
      try {
        const { approval } = await buyer.execute(
          quote,
          offer.input,
          AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        );
        await operation.complete(approval.approvedAtomic, 'settled');
        return approval.approvedAtomic;
      } finally {
        operation.abandon();
      }
    },
  };
}

for (const [opened, step] of [
  [false, STEPS.ALLOCATED],
  [false, STEPS.BEGUN],
  [false, STEPS.CONNECTING],
  [true, STEPS.ALLOCATED],
  [true, STEPS.BEGUN],
] as const)
  void test(`a question from an API key cancelled while ${step} ${opened ? 'on an open channel' : 'before the first channel'} gives its reserved money back`, async (t) => {
    const buyer = await keyedBuyer(t);
    const paid = opened ? await buyer.ask(1) : '0';
    await assert.rejects(buyer.ask(2, step));
    assert.deepEqual(await buyer.amounts(), {
      blocked: false,
      reservedAtomic: '0',
      spentAtomic: paid,
    });
    const next = await buyer.ask(3);
    assert.deepEqual(await buyer.amounts(), {
      blocked: false,
      reservedAtomic: '0',
      spentAtomic: String(BigInt(paid) + BigInt(next)),
    });
    assert.equal(buyer.offer.generations(), opened ? 2 : 1);
  });

void test('a question from an API key cancelled once it is leaving keeps its reserved money until it is proven', async (t) => {
  const buyer = await keyedBuyer(t);
  const paid = await buyer.ask(1);
  await assert.rejects(buyer.ask(2, STEPS.SENDING));
  const { reservedAtomic, spentAtomic } = await buyer.amounts();
  assert.notEqual(reservedAtomic, '0');
  assert.equal(spentAtomic, paid);
});
