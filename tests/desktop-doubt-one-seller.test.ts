import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';

import { X402Budget } from '@gyblos/desktop/x402-budget';
import {
  createX402Handlers,
  type ManagedBuyerPorts,
} from '@gyblos/desktop/x402-handlers';
import {
  DESKTOP_X402,
  paidSellerLimitNotice,
  parseX402Result,
  X402_ACTION,
} from '@gyblos/desktop/x402-model';
import { answerRecordable } from '@gyblos/desktop/x402-uncertain';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { batchDeferred } from './support/batch-deferred';
import { devnetClient } from './support/desktop-network';
import { policy, reply, token } from './support/desktop-paid-chat';

const TRANSACTION = '1'.repeat(64);
const paid = {
  ...policy,
  paidAuto: true as const,
  autoRoutes: [
    { id: policy.model, modelId: policy.model, maxTokens: policy.maxTokens },
  ],
  depositAtomic: '1000000',
  lifetimeMs: 3600000,
};

function binding(seller: string) {
  return {
    channelId: '1'.repeat(32),
    requestId: 'aa'.repeat(16),
    sellerNodeId: seller.repeat(32),
    baseAtomic: '0',
  };
}
async function ledger() {
  const opening = desktopOpening({
    GYBLOS_HOME: await mkdtemp(join(tmpdir(), 'gyb-one-seller-')),
  });
  let saved: string | undefined;
  const files = {
    read: async () => saved,
    write: async (text: string) => {
      saved = text;
    },
  };
  const open = () => new X402Budget(files, opening);
  const cut = async (budget: X402Budget, id: string, seller: string) => {
    const intent = randomUUID();
    await budget.reserve(id, policy, intent);
    await opening.consume(intent, binding(seller));
    await budget.recoverOpening();
  };
  return { files, open, cut };
}

void test('a sent question with an unknown charge does not stop the next one, also after a restart', async () => {
  const { open, cut } = await ledger();
  await cut(open(), 'cut', 'bb');
  const restarted = open();
  const summary = await restarted.summary();
  assert.equal(summary.blocked, false);
  assert.deepEqual(
    summary.uncertain?.map((item) => item.id),
    ['cut'],
  );
  await assert.rejects(restarted.reserve('cut', policy, randomUUID()));
  await restarted.reserve('next', policy, randomUUID());
});

void test('the most each question in doubt can cost stays committed against the chat limit', async () => {
  const { open, cut } = await ledger();
  const budget = open();
  await budget.authorize(policy, '250');
  await cut(budget, 'first', 'bb');
  await cut(budget, 'second', 'cc');
  await assert.rejects(
    budget.reserve('third', policy, randomUUID()),
    /Remaining budget/,
  );
  assert.match(
    paidSellerLimitNotice(
      { ...paid, policyId: policy.policyId },
      await budget.summary(),
    ) ?? '',
    /Increase the budget/,
  );
  const restarted = open();
  assert.equal(
    await restarted.review(async (ref) =>
      ref.sellerNodeId === binding('bb').sellerNodeId
        ? { chargeAtomic: '40', transaction: TRANSACTION }
        : undefined,
    ),
    false,
  );
  const settled = await restarted.summary();
  assert.equal(settled.spentAtomic, '40');
  assert.deepEqual(
    settled.uncertain?.map((item) => item.id),
    ['second'],
  );
  await restarted.reserve('third', policy, randomUUID());
});

void test('a question in doubt is checked with its own reference after another question was sent', async () => {
  const { open, cut } = await ledger();
  const budget = open();
  await cut(budget, 'first', 'bb');
  await cut(budget, 'second', 'cc');
  const seen: string[] = [];
  assert.equal(
    await budget.review(async (ref) => {
      seen.push(ref.sellerNodeId);
      return { chargeAtomic: '30', transaction: TRANSACTION };
    }),
    true,
  );
  assert.deepEqual(seen.sort(), ['bb'.repeat(32), 'cc'.repeat(32)]);
  const summary = await budget.summary();
  assert.equal(summary.uncertain, undefined);
  assert.deepEqual(summary.records.map((record) => record.id).sort(), [
    'first',
    'second',
  ]);
});

void test('a question the seller declined before charging leaves the doubt without a record', async () => {
  const { open, cut } = await ledger();
  const budget = open();
  await cut(budget, 'declined', 'bb');
  assert.equal(
    await budget.review(async () => ({ chargeAtomic: '0', transaction: null })),
    true,
  );
  assert.deepEqual((await budget.summary()).records, []);
});

void test('a spending record with an invalid question in doubt stops spending and is not overwritten', async () => {
  const { files, open, cut } = await ledger();
  await cut(open(), 'cut', 'bb');
  const saved = JSON.parse((await files.read()) ?? '') as {
    uncertain: Record<string, unknown>[];
  };
  for (const uncertain of [
    'cut',
    [{ ...saved.uncertain[0], ref: null }],
    [saved.uncertain[0], saved.uncertain[0]],
  ]) {
    const text = JSON.stringify({ ...saved, uncertain });
    await files.write(text);
    await assert.rejects(open().summary());
    await assert.rejects(open().reserve('next', policy, randomUUID()));
    assert.equal(await files.read(), text);
  }
});

void test('free answers leave room in the history for every question in doubt', async () => {
  const { files, open, cut } = await ledger();
  await cut(open(), 'cut', 'bb');
  const saved = JSON.parse((await files.read()) ?? '');
  const free = { ...policy, maxAtomic: '0' };
  await files.write(
    JSON.stringify({
      ...saved,
      summary: {
        ...saved.summary,
        records: Array.from(
          { length: DESKTOP_X402.MAX_RECORDS - 1 },
          (_, index) => ({
            id: `free-${index}`,
            policy: free,
            sessionId: randomUUID(),
            at: 1,
            chargeAtomic: '0',
            transaction: null,
            free: true,
          }),
        ),
      },
    }),
  );
  const budget = open();
  const summary = await budget.summary();
  assert.equal(answerRecordable(summary, 'one-more'), false);
  await assert.rejects(budget.recordFree('one-more', free));
  assert.equal(
    await budget.review(async () => ({
      chargeAtomic: '40',
      transaction: TRANSACTION,
    })),
    true,
  );
  assert.deepEqual((await budget.summary()).uncertain, undefined);
});

void test('a check that ends while another question is being sent still reports what it proved', async () => {
  const { open, cut } = await ledger();
  const budget = open();
  await cut(budget, 'cut', 'bb');
  await budget.reserve('live', policy, randomUUID());
  assert.equal(
    await budget.review(async () => {
      await budget.cancelUnsent('live');
      await budget.reserve('later', policy, randomUUID());
      return { chargeAtomic: '40', transaction: TRANSACTION };
    }),
    false,
  );
  assert.equal((await budget.summary()).uncertain, undefined);
});

void test('a free question cannot take the name of a question in doubt', async () => {
  const { open, cut } = await ledger();
  const budget = open();
  await cut(budget, 'cut', 'bb');
  const summary = await budget.summary();
  assert.equal(answerRecordable(summary, 'cut'), false);
  assert.equal(answerRecordable(summary, 'other'), true);
  await assert.rejects(budget.recordFree('cut', { ...policy, maxAtomic: '0' }));
});

async function window(
  ports: Partial<ManagedBuyerPorts> = {},
  answer: (posts: number) => Response = () => Response.json(reply()),
) {
  const opening = desktopOpening({
    GYBLOS_HOME: await mkdtemp(join(tmpdir(), 'gyb-one-seller-window-')),
  });
  let saved: string | undefined;
  const budget = new X402Budget(
    {
      read: async () => saved,
      write: async (text) => {
        saved = text;
      },
    },
    opening,
  );
  let posts = 0;
  const client = devnetClient(budget, async (_url, options) => {
    if (options?.method !== 'POST') return Response.json(paid);
    const request = JSON.parse(String(options.body));
    posts++;
    await opening.consume(
      String(request[BUYER_API.OPENING_INTENT_FIELD]),
      binding(posts === 1 ? 'bb' : 'cc'),
    );
    if (posts === 1) throw new Error('synthetic lost connection');
    return answer(posts);
  });
  await client.connect(
    'http://127.0.0.1:8090/v1/chat/completions',
    token,
    true,
  );
  const frame = {};
  const handle = createX402Handlers(
    client,
    budget,
    { contents: frame, mainFrame: () => frame, destroyed: () => false },
    async () => {},
    { start: async () => {}, ...ports },
  );
  const run = async (input: unknown) =>
    parseX402Result(
      await handle({ sender: frame, senderFrame: frame }, [input]),
    );
  const send = (id: string) =>
    run({
      action: X402_ACTION.SEND,
      id,
      prompt: 'synthetic',
      auto: true,
      model: policy.model,
      policyId: policy.policyId,
    });
  return { run, send };
}

void test('after a paid answer is cut the window sends the next question at once and clears the doubt by itself', async () => {
  let settled = false;
  let reads = 0;
  let changes = 0;
  const cleared = batchDeferred<void>();
  const app = await window({
    review: async () => {
      reads++;
      return settled
        ? { chargeAtomic: '30', transaction: TRANSACTION }
        : undefined;
    },
    changed: () => {
      changes++;
      cleared.resolve();
    },
  });
  const failed = await app.send('cut');
  assert.equal(failed.summary.blocked, false);
  assert.equal(failed.summary.uncertain?.length, 1);
  assert.doesNotMatch(failed.error ?? '', /blocked/);
  const next = await app.send('next');
  assert.equal(next.error, undefined);
  assert.equal(next.reply?.text, 'Hello from the model');
  settled = true;
  await cleared.promise;
  assert.ok(reads > 1);
  assert.equal(changes, 1);
  const summary = (await app.run({ action: X402_ACTION.STATUS })).summary;
  assert.equal(summary.uncertain, undefined);
  assert.deepEqual(summary.records.map((record) => record.id).sort(), [
    'cut',
    'next',
  ]);
});

void test('checking a payment that is still unknown says so without stopping new questions', async () => {
  const app = await window({ review: async () => undefined });
  await app.send('cut');
  const checked = await app.run({ action: X402_ACTION.REVIEW });
  assert.match(checked.error ?? '', /could not be confirmed yet/);
  assert.equal(checked.summary.blocked, false);
  assert.equal((await app.send('next')).error, undefined);
});

void test('a silent seller is asked again later without anyone pressing anything', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const cleared = batchDeferred<void>();
  const app = await window({
    review: async () =>
      ++reads > BUYER_PAYMENT_REVIEW.offsetsMs.length
        ? { chargeAtomic: '30', transaction: TRANSACTION }
        : undefined,
    changed: cleared.resolve,
  });
  await app.send('cut');
  let done = false;
  void cleared.promise.then(() => (done = true));
  const started = performance.now();
  while (!done && performance.now() - started < 20000) {
    t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
    await turn();
  }
  assert.equal(done, true);
  assert.equal(
    (await app.run({ action: X402_ACTION.STATUS })).summary.uncertain,
    undefined,
  );
});
