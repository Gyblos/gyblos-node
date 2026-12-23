import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  paidChannelEligibility,
  poolChannelSeller,
} from '@gyblos/buyer/channel-eligibility';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import type { BuyerSessionPolicy } from '@gyblos/node/session-policy';
import {
  inspectBatchPool,
  type BatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';
import { slotId } from './support/pool-slots';

const POLICY: BuyerSessionPolicy = {
  depositAtomic: '10000',
  renewalBudgetAtomic: '20000',
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  lifetimeMs: 3600000,
  withdrawDelaySeconds: 900,
};

async function returning(
  t: { after(run: () => Promise<void>): void },
  policy: BuyerSessionPolicy,
  restart: boolean,
  final = policy,
  retired?: (channelId: string) => boolean,
) {
  const f = await multisellerLoopback('20000');
  t.after(f.close);
  let buyer = createBuyerSessionPool({ ...f.options, policy, retired });
  t.after(() => buyer.close());
  const signal = new AbortController().signal;
  const [a, b] = f.offers;
  await buyer.execute(await a!.quote(1), a!.input, signal);
  const first = (await inspectBatchPool(f.paths))[0]!.stored!.snapshot
    .channelId;
  await buyer.settle(signal);
  await buyer.execute(await b!.quote(2), b!.input, signal);
  if (restart) {
    await buyer.close();
    buyer = createBuyerSessionPool({ ...f.options, policy: final });
  }
  f.a.time(f.a.now() + 1);
  const ask = async () => buyer.execute(await a!.quote(3), a!.input, signal);
  return { f, first, ask, buyer: () => buyer };
}

void test('continue mode: A, settle, B, then A again renews A in its own row, in process and after a restart', async (t) => {
  for (const restart of [false, true]) {
    const { f, first, ask, buyer } = await returning(t, POLICY, restart);
    await assert.rejects(ask(), { code: SESSION_CODES.BINDING });
    const rows = await inspectBatchPool(f.paths);
    const a = rows.find(
      (row) => row.terms.sellerNodeId === f.a.terms.sellerNodeId,
    )!;
    assert.ok(a.terms.expiresAt > f.a.terms.expiresAt);
    assert.equal(a.stored?.snapshot.channelId, '');
    assert.equal(a.priorSpentAtomic, '40');
    assert.equal(a.stored?.priorSpentAtomic, '40');
    assert.equal(a.uncertain, false);
    assert.equal(rows.length, 2);
    assert.notEqual(first, '');
    assert.deepEqual(f.a.calls, ['deposit', 'refund']);
    const b = f.offers[1]!;
    await buyer().execute(
      await b.quote(4),
      b.input,
      new AbortController().signal,
    );
  }
});

void test('a seller whose settled channel was marked retired in memory opens a new channel once the close is proven', async (t) => {
  const closed = new Set<string>();
  const { f, first, ask } = await returning(
    t,
    POLICY,
    false,
    POLICY,
    (channelId) => closed.has(channelId),
  );
  closed.add(first);
  await assert.rejects(ask(), { code: SESSION_CODES.BINDING });
  const row = (await inspectBatchPool(f.paths)).find(
    (entry) => entry.terms.sellerNodeId === f.a.terms.sellerNodeId,
  );
  assert.equal(row?.stored?.snapshot.channelId, '');
  assert.equal(row.priorSpentAtomic, '40');
});

void test('a returning seller needs confirmation under ask and opens nothing under stop', async (t) => {
  for (const [whenExhausted, code] of [
    [CHANNEL_WHEN_EXHAUSTED.ASK, SESSION_CODES.REPLACEMENT_REQUIRED],
    [CHANNEL_WHEN_EXHAUSTED.STOP, SESSION_CODES.CLOSED],
  ] as const) {
    const { f, ask } = await returning(t, POLICY, true, {
      depositAtomic: POLICY.depositAtomic,
      lifetimeMs: POLICY.lifetimeMs,
      withdrawDelaySeconds: POLICY.withdrawDelaySeconds,
      whenExhausted,
    });
    await assert.rejects(ask(), { code });
    assert.deepEqual(f.a.calls, ['deposit', 'refund']);
  }
});

void test('paid channel eligibility treats a returned pooled seller as new under continue and ask, and as closed under stop', async (t) => {
  const { f } = await returning(t, POLICY, true);
  const decide = (
    whenExhausted: BuyerSessionPolicy['whenExhausted'],
    replacementConfirmed = false,
  ) =>
    paidChannelEligibility(
      { GYBLOS_HOME: join(f.a.root, 'multi') },
      {
        payer: f.a.terms.buyer,
        network: f.a.terms.network,
        mint: f.a.terms.mint,
        nodeId: f.a.terms.sellerNodeId,
        owner: f.a.terms.owner,
        maxAtomic: '100',
        replacementConfirmed,
        renewalPolicy: {
          depositAtomic: POLICY.depositAtomic,
          whenExhausted,
          ...(whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE && {
            renewalBudgetAtomic: POLICY.renewalBudgetAtomic,
          }),
        },
      },
      f.a.now,
      async () => SESSION_STATES.CLOSED,
      new AbortController().signal,
    );
  assert.equal((await decide(CHANNEL_WHEN_EXHAUSTED.CONTINUE)).blocker, null);
  assert.equal(
    (await decide(CHANNEL_WHEN_EXHAUSTED.ASK)).blocker,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
  assert.equal((await decide(CHANNEL_WHEN_EXHAUSTED.ASK, true)).blocker, null);
  assert.equal(
    (await decide(CHANNEL_WHEN_EXHAUSTED.STOP)).blocker,
    SESSION_CODES.CLOSED,
  );
});

async function freedSeller(
  t: { after(run: () => Promise<void>): void },
  restart?: Pick<BuyerSessionPolicy, 'whenExhausted'>,
  replacementAllowed?: () => Promise<boolean>,
) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  let pool: BatchBuyerPool | undefined;
  let buyer = createBuyerSessionPool({
    ...f.options,
    policy: { ...POLICY, renewalBudgetAtomic: '1000000' },
    pool: async () => (pool = await f.options.pool()),
  });
  t.after(() => buyer.close());
  const signal = new AbortController().signal;
  const [a, b] = f.offers;
  await buyer.execute(await a!.quote(1), a!.input, signal);
  await f.a.seller().close();
  await buyer.reconcile(signal);
  for (let index = 0; index < BATCH_SESSION_DEFAULTS.maxSessions - 1; index++)
    await pool!.allocate({ ...f.a.terms, sellerNodeId: slotId(index) });
  await buyer.execute(await b!.quote(2), b!.input, signal);
  const freed = await inspectBatchPool(f.paths);
  assert.equal(
    freed.some((row) => row.terms.sellerNodeId === f.a.terms.sellerNodeId),
    false,
  );
  await f.b.seller().close();
  await buyer.reconcile(signal);
  if (restart) {
    await buyer.close();
    buyer = createBuyerSessionPool({
      ...f.options,
      policy: {
        depositAtomic: POLICY.depositAtomic,
        lifetimeMs: POLICY.lifetimeMs,
        withdrawDelaySeconds: POLICY.withdrawDelaySeconds,
        whenExhausted: restart.whenExhausted,
      },
      replacementAllowed,
    });
  }
  f.a.time(f.a.now() + 1);
  const calls = [...f.a.calls];
  const ask = async () => buyer.execute(await a!.quote(3), a!.input, signal);
  return { f, ask, calls };
}

void test('a seller whose freed row is taken again opens a new channel instead of reusing its closed session', async (t) => {
  const { f, ask } = await freedSeller(t);
  await assert.rejects(ask(), { code: SESSION_CODES.BINDING });
  const row = (await inspectBatchPool(f.paths)).find(
    (entry) => entry.terms.sellerNodeId === f.a.terms.sellerNodeId,
  )!;
  assert.ok(row.terms.expiresAt > f.a.terms.expiresAt);
  assert.equal(row.stored?.snapshot.channelId, '');
  assert.equal(row.uncertain, false);
});

void test('a seller whose freed row is taken again opens nothing under stop', async (t) => {
  const { f, ask, calls } = await freedSeller(t, {
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.STOP,
  });
  const prepared = f.prepared();
  await assert.rejects(ask(), (error: unknown) => {
    assert.ok(error instanceof UnsentSellerChoiceError);
    assert.equal(error.code, SESSION_CODES.REPLACEMENT_REQUIRED);
    return true;
  });
  assert.deepEqual(f.a.calls, calls);
  assert.equal(f.prepared(), prepared);
});

void test('a seller whose freed row is taken again needs the owner confirmation under ask', async (t) => {
  const { f, ask, calls } = await freedSeller(t, {
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK,
  });
  await assert.rejects(ask(), (error: unknown) => {
    assert.ok(error instanceof UnsentSellerChoiceError);
    assert.equal(error.code, SESSION_CODES.REPLACEMENT_REQUIRED);
    return true;
  });
  assert.deepEqual(f.a.calls, calls);
});

void test('a confirmed seller whose freed row is taken again opens a new channel under ask', async (t) => {
  const { f, ask } = await freedSeller(
    t,
    { whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK },
    async () => true,
  );
  await assert.rejects(ask(), { code: SESSION_CODES.BINDING });
  const row = (await inspectBatchPool(f.paths)).find(
    (entry) => entry.terms.sellerNodeId === f.a.terms.sellerNodeId,
  )!;
  assert.ok(row.terms.expiresAt > f.a.terms.expiresAt);
  assert.equal(row.stored?.snapshot.channelId, '');
});

void test('paid channel eligibility asks before a seller whose freed row would be taken again, and honors the confirmation', async (t) => {
  const { f } = await freedSeller(t);
  const environment = { GYBLOS_HOME: join(f.a.root, 'multi') };
  const decide = async (
    whenExhausted: BuyerSessionPolicy['whenExhausted'],
    replacementConfirmed = false,
  ) =>
    (
      await paidChannelEligibility(
        environment,
        {
          payer: f.a.terms.buyer,
          network: f.a.terms.network,
          mint: f.a.terms.mint,
          nodeId: f.a.terms.sellerNodeId,
          owner: f.a.terms.owner,
          maxAtomic: '100',
          replacementConfirmed,
          renewalPolicy: {
            depositAtomic: POLICY.depositAtomic,
            whenExhausted,
            ...(whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE && {
              renewalBudgetAtomic: POLICY.renewalBudgetAtomic,
            }),
          },
        },
        f.a.now,
        async () => SESSION_STATES.CLOSED,
        new AbortController().signal,
      )
    ).blocker;
  assert.equal(await decide(CHANNEL_WHEN_EXHAUSTED.CONTINUE), null);
  assert.equal(
    await decide(CHANNEL_WHEN_EXHAUSTED.STOP),
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
  assert.equal(
    await poolChannelSeller(environment, f.a.terms.sellerNodeId),
    f.a.terms.sellerNodeId,
  );
  assert.equal(
    await decide(CHANNEL_WHEN_EXHAUSTED.ASK),
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
  assert.equal(await decide(CHANNEL_WHEN_EXHAUSTED.ASK, true), null);
});
