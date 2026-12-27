import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { KeyReviewFollowUp } from '@gyblos/buyer/api-key-follow-up';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';

const scope = {
  network: 'synthetic-network',
  mint: '1'.repeat(32),
  payer: '2'.repeat(32),
};
const quote = {
  maxAtomic: '80',
  requestId: 'synthetic-request',
  requestDigest: 'a'.repeat(64),
  sellerNodeId: 'b'.repeat(64),
};
function storage() {
  let saved: string | undefined;
  return {
    read: async () => saved,
    write: async (text: string) => {
      saved = text;
    },
  };
}
async function flush() {
  for (let index = 0; index < 20; index++)
    await new Promise((resolve) => setImmediate(resolve));
}
async function abandoned(
  t: TestContext,
  confirmCharge: () => Promise<string | undefined>,
  until: () => Promise<number | undefined>,
) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const keys = await createBuyerApiKeys({
    files: storage(),
    scope,
    confirmCharge,
    followUp: new KeyReviewFollowUp(async () => {
      const expiresAt = await until();
      return () =>
        expiresAt === undefined
          ? undefined
          : { expiresAt, requestId: null, uncertain: false };
    }),
  });
  t.after(() => keys.close());
  const key = await keys.create('Client', '100');
  const operation = keys.operation(key.id);
  await operation.reserve(quote);
  operation.abandon();
  await keys.reconcileAbandoned();
  await flush();
  return keys;
}

void test('an abandoned paid reservation is reviewed again every follow-up interval until its proof appears', async (t) => {
  let calls = 0;
  let charge: string | undefined;
  const keys = await abandoned(
    t,
    async () => {
      calls++;
      return charge;
    },
    async () => Date.now() + 3_600_000,
  );
  assert.equal(calls, 1);
  assert.equal((await keys.snapshot()).blocked, true);
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 2);
  assert.equal((await keys.snapshot()).blocked, true);
  charge = '5';
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 3);
  assert.equal((await keys.snapshot()).blocked, false);
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 3);
});

void test('follow-up reviews stop once the channel has expired and stay blocked', async (t) => {
  let calls = 0;
  let until = Date.now() + 3_600_000;
  const keys = await abandoned(
    t,
    async () => {
      calls++;
      return undefined;
    },
    async () => until,
  );
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 2);
  until = Date.now() - 1;
  for (let index = 0; index < 3; index++) {
    t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
    await flush();
  }
  assert.equal(calls, 2);
  assert.equal((await keys.snapshot()).blocked, true);
});

void test('no follow-up review runs without a known channel expiry', async (t) => {
  let calls = 0;
  const keys = await abandoned(
    t,
    async () => {
      calls++;
      return undefined;
    },
    async () => undefined,
  );
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 1);
  assert.equal((await keys.snapshot()).blocked, true);
});

void test('closing the key ledger stops pending follow-up reviews', async (t) => {
  let calls = 0;
  const keys = await abandoned(
    t,
    async () => {
      calls++;
      return undefined;
    },
    async () => Date.now() + 3_600_000,
  );
  await keys.close();
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 1);
});

void test('a follow-up review waits for the one in flight instead of starting another', async (t) => {
  let calls = 0;
  let release: (value: string | undefined) => void = () => {};
  const keys = await abandoned(
    t,
    () => {
      calls++;
      if (calls !== 2) return Promise.resolve(undefined);
      return new Promise<string | undefined>((resolve) => {
        release = resolve;
      });
    },
    async () => Date.now() + 3_600_000,
  );
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 2);
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 2);
  release(undefined);
  await flush();
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 3);
  assert.equal((await keys.snapshot()).blocked, true);
});

void test('a failed channel expiry read is retried on the next follow-up', async (t) => {
  let calls = 0;
  let reads = 0;
  const keys = await abandoned(
    t,
    async () => {
      calls++;
      return undefined;
    },
    async () => {
      reads++;
      if (reads === 1) throw new Error('synthetic busy pool');
      return Date.now() + 3_600_000;
    },
  );
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 1);
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 2);
  assert.equal((await keys.snapshot()).blocked, true);
});

void test('follow-up reviews stop after repeated failed channel expiry reads', async (t) => {
  let calls = 0;
  let reads = 0;
  const keys = await abandoned(
    t,
    async () => {
      calls++;
      return undefined;
    },
    async () => {
      reads++;
      throw new Error('synthetic unreadable pool');
    },
  );
  for (let index = 0; index < 6; index++) {
    t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
    await flush();
  }
  assert.equal(reads, BUYER_PAYMENT_REVIEW.followUpReadFailures);
  assert.equal(calls, 1);
  assert.equal((await keys.snapshot()).blocked, true);
});

void test('follow-up reviews back off after five minutes, doubling to a five-minute cap', async (t) => {
  let calls = 0;
  await abandoned(
    t,
    async () => {
      calls++;
      return undefined;
    },
    async () => Date.now() + 86_400_000,
  );
  const step = BUYER_PAYMENT_REVIEW.followUpMs;
  async function stepsToNextReview() {
    const before = calls;
    for (let steps = 1; steps <= 40; steps++) {
      t.mock.timers.tick(step);
      await flush();
      if (calls > before) return steps;
    }
    return 0;
  }
  const fast = [];
  for (let index = 0; index < 20; index++) fast.push(await stepsToNextReview());
  assert.deepEqual(fast, Array(20).fill(1));
  const slow = [];
  for (let index = 0; index < 6; index++) slow.push(await stepsToNextReview());
  assert.deepEqual(slow, [2, 4, 8, 16, 20, 20]);
});

function provenRow(
  t: TestContext,
  row: () => {
    expiresAt: number;
    requestId: string | null;
    uncertain: boolean;
  },
  reconcile: () => Promise<unknown>,
) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const followUp = new KeyReviewFollowUp(async () => () => row(), reconcile);
  const keys = { reviewable: () => [], reconcileAbandoned: async () => {} };
  t.after(() => followUp.stop());
  followUp.followProven(quote.sellerNodeId, quote.requestId);
  followUp.schedule(keys);
  return followUp;
}

void test('a proven charge whose pool row stays uncertain is reconciled again until the row clears', async (t) => {
  let calls = 0;
  let uncertain = true;
  const expiresAt = Date.now() + 3_600_000;
  provenRow(
    t,
    () => ({
      expiresAt,
      requestId: uncertain ? quote.requestId : null,
      uncertain,
    }),
    async () => {
      calls++;
    },
  );
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 1);
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 2);
  uncertain = false;
  for (let index = 0; index < 3; index++) {
    t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMaxMs);
    await flush();
  }
  assert.equal(calls, 2);
});

void test('a refused pool reconcile waits for the next follow-up, and follow-ups stop at channel expiry', async (t) => {
  let calls = 0;
  let expiresAt = Date.now() + 3_600_000;
  provenRow(
    t,
    () => ({ expiresAt, requestId: quote.requestId, uncertain: true }),
    async () => {
      calls++;
      throw new Error('synthetic busy pool');
    },
  );
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.equal(calls, 2);
  expiresAt = Date.now() - 1;
  for (let index = 0; index < 3; index++) {
    t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMaxMs);
    await flush();
  }
  assert.equal(calls, 2);
});

void test('a proven charge is reconciled with its own seller only', async (t) => {
  const asked: (string | undefined)[] = [];
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const expiresAt = Date.now() + 3_600_000;
  const followUp = new KeyReviewFollowUp(
    async () => () => ({
      expiresAt,
      requestId: quote.requestId,
      uncertain: true,
    }),
    async (_signal, sellerNodeId) => {
      asked.push(sellerNodeId);
    },
  );
  t.after(() => followUp.stop());
  followUp.followProven(quote.sellerNodeId, quote.requestId);
  followUp.schedule({
    reviewable: () => [],
    reconcileAbandoned: async () => {},
  });
  t.mock.timers.tick(BUYER_PAYMENT_REVIEW.followUpMs);
  await flush();
  assert.deepEqual(asked, [quote.sellerNodeId]);
});
