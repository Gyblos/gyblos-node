import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { CHAT_COMMANDS } from '@gyblos/buyer/constants';
import { chatSession } from '@gyblos/node-app/buyer-chat-cli';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { adoptedPool } from './support/adopted-pool';
import { poolUnresolved } from './support/pool-unresolved';
import { refusedOpening } from './support/refused-opening';

type Policy =
  (typeof CHANNEL_WHEN_EXHAUSTED)[keyof typeof CHANNEL_WHEN_EXHAUSTED];
type Fixture = Awaited<ReturnType<typeof adoptedPool>>['f'];

async function retiredPool(t: { after(run: () => Promise<void>): void }) {
  const pool = await adoptedPool(t, [], CHANNEL_WHEN_EXHAUSTED.CONTINUE);
  await pool.buyer.returnExpired(pool.signal);
  pool.f.a.time(pool.f.a.terms.expiresAt + 1);
  await pool.f.a.seller().close();
  await pool.buyer.returnExpired(pool.signal);
  assert.equal(await poolUnresolved(pool.buyer), false);
  await pool.buyer.reconcile(pool.signal);
  return pool;
}

async function askingBuyer(
  t: { after(run: () => Promise<void>): void },
  f: Fixture,
  policy: Policy,
) {
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: {
      ...f.options.policy,
      ...(policy === CHANNEL_WHEN_EXHAUSTED.ASK
        ? {}
        : { renewalBudgetAtomic: '30000' }),
      whenExhausted: policy,
    },
  });
  t.after(buyer.close);
  return buyer;
}

function ownEligibility(f: Fixture, whenExhausted: Policy) {
  return paidChannelEligibility(
    { GYBLOS_HOME: join(f.a.root, 'multi') },
    {
      payer: f.a.terms.buyer,
      network: f.a.terms.network,
      mint: f.a.terms.mint,
      nodeId: f.a.terms.sellerNodeId,
      owner: f.a.terms.owner,
      renewalPolicy: {
        depositAtomic: f.a.terms.depositAtomic,
        whenExhausted,
      },
    },
    f.a.now,
    async () => SESSION_STATES.CLOSED,
    new AbortController().signal,
  );
}

void test('a retired adopted channel asks the owner under ask before any new channel with its seller', async (t) => {
  const { f, buyer } = await retiredPool(t);
  await buyer.close();
  const asking = await askingBuyer(t, f, CHANNEL_WHEN_EXHAUSTED.ASK);
  const signal = new AbortController().signal;
  const refused = await asking
    .execute(await f.offers[0]!.quote(2), f.offers[0]!.input, signal)
    .then(
      () => undefined,
      (error: unknown) => error,
    );
  assert.ok(refused instanceof Error && 'code' in refused);
  assert.equal(refused.code, SESSION_CODES.REPLACEMENT_REQUIRED);
});

void test('a retired adopted channel asks the owner in eligibility under ask', async (t) => {
  const { f } = await retiredPool(t);
  assert.equal(
    (await ownEligibility(f, CHANNEL_WHEN_EXHAUSTED.ASK)).blocker,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
});

void test('a retired adopted channel does not block its own seller in eligibility under continue', async (t) => {
  const { f } = await retiredPool(t);
  assert.equal(
    (await ownEligibility(f, CHANNEL_WHEN_EXHAUSTED.CONTINUE)).blocker,
    null,
  );
});

void test('a retired adopted channel still asks the owner in eligibility once another seller has a channel', async (t) => {
  const { f, buyer, signal } = await adoptedPool(
    t,
    [],
    CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  );
  await buyer.execute(await f.offers[1]!.quote(1), f.offers[1]!.input, signal);
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  assert.equal(await poolUnresolved(buyer), false);
  assert.equal(
    (await ownEligibility(f, CHANNEL_WHEN_EXHAUSTED.ASK)).blocker,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
});

void test('a retired adopted channel can be replaced after its row is withdrawn while another seller has a channel', async (t) => {
  const { f, buyer, signal } = await adoptedPool(
    t,
    [],
    CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  );
  await buyer.execute(await f.offers[1]!.quote(1), f.offers[1]!.input, signal);
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  assert.equal(await poolUnresolved(buyer), false);
  await buyer.settle(signal);
  assert.deepEqual(
    (await f.options.inspect()).map((row) => row.terms.sellerNodeId),
    [f.b.terms.sellerNodeId],
  );
  assert.equal(
    (await ownEligibility(f, CHANNEL_WHEN_EXHAUSTED.ASK)).blocker,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
  f.a.time(f.a.now() + 1);
  await assert.rejects(
    buyer.execute(await f.offers[0]!.quote(2), f.offers[0]!.input, signal),
    refusedOpening,
  );
  const replaced = (await f.options.inspect()).find((row) => row.legacy);
  assert.equal(replaced?.stored?.snapshot.channelId, '');
  assert.equal(replaced.priorSpentAtomic, '40');
});

void test('a closed adopted channel whose refund is recorded still counts in the summary totals', async (t) => {
  const { f, buyer, signal } = await adoptedPool(
    t,
    [],
    CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  );
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  const totals = await buyer.reconcile(signal);
  assert.deepEqual(totals, {
    chargedAtomic: '40',
    refundedAtomic: String(BigInt(f.a.terms.depositAtomic) - 40n),
  });
});

void test('a closed adopted channel whose refund is recorded still counts in the summary totals after unresolved runs first', async (t) => {
  const { f, buyer, signal } = await adoptedPool(
    t,
    [],
    CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  );
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  assert.equal(await poolUnresolved(buyer), false);
  const totals = await buyer.reconcile(signal);
  assert.deepEqual(totals, {
    chargedAtomic: '40',
    refundedAtomic: String(BigInt(f.a.terms.depositAtomic) - 40n),
  });
});

function otherEligibility(f: Fixture) {
  return paidChannelEligibility(
    { GYBLOS_HOME: join(f.a.root, 'multi') },
    {
      payer: f.b.terms.buyer,
      network: f.b.terms.network,
      mint: f.b.terms.mint,
      nodeId: f.b.terms.sellerNodeId,
      owner: f.b.terms.owner,
      renewalPolicy: {
        depositAtomic: f.b.terms.depositAtomic,
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      },
    },
    f.a.now,
    async () => SESSION_STATES.CLOSED,
    new AbortController().signal,
  );
}

void test('after its only legacy row is withdrawn, another seller is not blocked by the closed legacy journal', async (t) => {
  const { f } = await retiredPool(t);
  assert.equal((await otherEligibility(f)).blocker, null);
});

void test('closing a seller whose closed adopted channel left the pool reports the recorded settlement', async (t) => {
  const { f, buyer, signal } = await retiredPool(t);
  const closed = await buyer.closeChannel(f.a.terms.sellerNodeId, signal);
  assert.deepEqual(closed.settlement, {
    chargedAtomic: '40',
    refundedAtomic: String(BigInt(f.a.terms.depositAtomic) - 40n),
  });
});

void test('resolving a seller whose closed adopted channel was withdrawn by an earlier summary does not fail', async (t) => {
  const { f, buyer, signal } = await adoptedPool(
    t,
    [],
    CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  );
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  await buyer.reconcile(signal);
  await buyer.close();
  const id = f.a.terms.sellerNodeId;
  const pool = await f.options.pool();
  await pool.list();
  assert.equal(await pool.resolve(id), true);
  await assert.doesNotReject(pool.resolve(id));
});

void test('a legacy settlement recorded while another seller stays open keeps its row until a summary completes', async (t) => {
  const { f, buyer, signal } = await adoptedPool(
    t,
    [],
    CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  );
  await buyer.execute(await f.offers[1]!.quote(1), f.offers[1]!.input, signal);
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  assert.equal(await poolUnresolved(buyer), false);
  assert.equal(await buyer.reconcile(signal), undefined);
  const listed = (await f.options.inspect()).map(
    (row) => row.terms.sellerNodeId,
  );
  assert.ok(listed.includes(f.a.terms.sellerNodeId));
  const totals = await buyer.settle(signal);
  assert.ok(totals);
  assert.ok(BigInt(totals.chargedAtomic) >= 40n);
  assert.ok(
    BigInt(totals.refundedAtomic!) >= BigInt(f.a.terms.depositAtomic) - 40n,
  );
});

void test('a settled legacy channel keeps reporting its totals after a summary has withdrawn its row', async (t) => {
  const { f, buyer, signal } = await adoptedPool(
    t,
    [],
    CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  );
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  const expected = {
    chargedAtomic: '40',
    refundedAtomic: String(BigInt(f.a.terms.depositAtomic) - 40n),
  };
  assert.deepEqual(await buyer.reconcile(signal), expected);
  assert.equal((await f.options.inspect()).length, 0);
  assert.deepEqual(await buyer.reconcile(signal), expected);
});

void test('a withdrawal that fails for a counted seller that is not legacy does not hide the settled totals', async (t) => {
  const { f, buyer, signal } = await adoptedPool(
    t,
    [],
    CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    (pool) => ({
      ...pool,
      withdrawLegacy: async (nodeId) => {
        const row = (await pool.list()).find(
          (entry) => entry.terms.sellerNodeId === nodeId,
        );
        if (row && !row.legacy) throw new Error('injected withdrawal failure');
        return pool.withdrawLegacy(nodeId);
      },
    }),
  );
  await buyer.execute(await f.offers[1]!.quote(1), f.offers[1]!.input, signal);
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  const totals = await buyer.settle(signal);
  assert.ok(totals);
  assert.ok(BigInt(totals.chargedAtomic) >= 40n);
});

void test('the chat settle command reports a settled legacy channel after its row is withdrawn', async (t) => {
  const { f, buyer, signal } = await adoptedPool(
    t,
    [],
    CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  );
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  assert.ok(await buyer.reconcile(signal));
  assert.equal((await f.options.inspect()).length, 0);
  const output: string[] = [];
  let reads = 0;
  await chatSession({
    model: 'synthetic',
    maxTokens: 8,
    maxAtomic: '100',
    usdc: true,
    request: async () => {
      throw new Error('no question is expected');
    },
    read: async () => (reads++ === 0 ? CHAT_COMMANDS.SETTLE : undefined),
    write: (value) => output.push(value),
    session: { ...f.options.policy, settle: () => buyer.settle(signal) },
  });
  const text = output.join('');
  assert.equal(text.includes('Settlement is pending'), false);
  assert.ok(text.includes('finalized charge 0.00004 USDC;'));
});
