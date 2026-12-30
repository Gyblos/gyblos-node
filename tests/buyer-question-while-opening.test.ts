import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { makeManager, type SessionState } from '@gyblos/buyer/session-manager';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { idleMarket } from './support/idle-market';

type Selection = Parameters<typeof paidChannelEligibility>[1];
type Observe = Parameters<typeof paidChannelEligibility>[3];
type Market = Awaited<ReturnType<typeof idleMarket>>;

function cast<T>(value: unknown): T {
  return value as T;
}

async function markReady(path: string, nodeId: string, ready: boolean) {
  const raw = JSON.parse(await readFile(path, 'utf8')) as {
    entries: { ready: boolean; terms: { sellerNodeId: string } }[];
  };
  for (const entry of raw.entries)
    if (entry.terms.sellerNodeId === nodeId) entry.ready = ready;
  await writeFile(path, JSON.stringify(raw), { mode: 0o600 });
}

function slowJournal({ f }: Market) {
  const reserved = batchDeferred<void>();
  const written = batchDeferred<void>();
  const buyer = createBuyerSessionPool({
    ...f.options,
    pool: async () => {
      const pool = await f.options.pool();
      return {
        ...pool,
        async allocate(...args: Parameters<typeof pool.allocate>) {
          const entry = await pool.allocate(...args);
          const { sellerNodeId } = entry.terms;
          await markReady(f.paths.state, sellerNodeId, false);
          reserved.resolve();
          await written.promise;
          await markReady(f.paths.state, sellerNodeId, true);
          return entry;
        },
      };
    },
  });
  return { buyer, reserved, written };
}

async function market(t: TestContext) {
  const made = await idleMarket(t, 1);
  const { offer } = await made.idle.quote(1);
  const check = (
    ports: Partial<Selection>,
    observe: Observe = async () => SESSION_STATES.OPEN,
  ) =>
    paidChannelEligibility(
      { GYBLOS_HOME: join(made.f.a.root, 'multi') },
      {
        ...offer,
        payer: offer.buyer,
        renewalPolicy: made.f.options.policy,
        replacementAuthorized: true,
        ...ports,
      },
      made.f.options.now,
      observe,
      t.signal,
    );
  return { made, check, offer };
}

void test('a question sent while its own channel is being written waits for it and is answered with one deposit', async (t) => {
  const { made, check } = await market(t);
  const { buyer, reserved, written } = slowJournal(made);
  t.after(() => written.resolve());
  t.after(buyer.close);
  const opening = buyer.prepare(await made.idle.quote(2), t.signal);
  await reserved.promise;
  const found = await check({
    activeRequest: buyer.ownsRequest,
    opensSeller: buyer.opensSeller,
  });
  assert.equal(found.blocker, null);
  const answering = buyer.execute(
    await made.idle.quote(3),
    made.idle.input,
    t.signal,
  );
  written.resolve();
  assert.equal(await opening, true);
  await answering;
  assert.equal(made.sent('deposit'), 1);
});

void test('a channel being written that nothing here is opening stays unknown', async (t) => {
  const { made, check, offer } = await market(t);
  const { buyer, reserved, written } = slowJournal(made);
  t.after(() => written.resolve());
  t.after(buyer.close);
  const opening = buyer.prepare(await made.idle.quote(2), t.signal);
  await reserved.promise;
  const elsewhere = await check({
    activeRequest: buyer.ownsRequest,
    opensSeller: (seller) => seller !== offer.nodeId,
  });
  assert.equal(elsewhere.blocker, SESSION_CODES.STATUS_UNKNOWN);
  written.resolve();
  await opening;
  assert.equal(buyer.opensSeller(offer.nodeId), false);
});

void test('a payment in doubt stays unknown even while this buyer works on its seller', async (t) => {
  const { made, check, offer } = await market(t);
  const pool = await made.f.options.pool();
  t.after(pool.dispose);
  await pool.allocate(made.f.a.terms);
  await pool.begin(offer.nodeId, '22'.repeat(16));
  const found = await check({
    activeRequest: () => false,
    opensSeller: () => true,
  });
  assert.equal(found.blocker, SESSION_CODES.STATUS_UNKNOWN);
});

void test('a chain read that fails once is repeated before the channel is called unknown', async (t) => {
  const { made, check } = await market(t);
  const buyer = createBuyerSessionPool(made.f.options);
  t.after(buyer.close);
  await buyer.prepare(await made.idle.quote(2), t.signal);
  let reads = 0;
  const found = await check({}, async () => {
    if (++reads === 1) throw new Error('read failed');
    return SESSION_STATES.OPEN;
  });
  assert.deepEqual([found.blocker, reads], [null, 2]);
  reads = 0;
  const lost = await check({}, async () => {
    reads++;
    throw new Error('read failed');
  });
  assert.deepEqual([lost.blocker, reads], [SESSION_CODES.STATUS_UNKNOWN, 3]);
});

void test('the question and the picker both ask whether this buyer is opening the channel', async (t) => {
  const { made, offer } = await market(t);
  const pool = await made.f.options.pool();
  t.after(pool.dispose);
  await pool.allocate(made.f.a.terms);
  await markReady(made.f.paths.state, offer.nodeId, false);
  const original = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = join(made.f.a.root, 'multi');
  t.after(() => {
    if (original === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = original;
  });
  const { policy } = made.f.options;
  const state: SessionState = {
    selections: new Map(),
    sending: new Map(),
    keysBlocked: async () => false,
  };
  const manager = makeManager(
    cast<Parameters<typeof makeManager>[0]>({
      prepared: {
        config: {
          sellers: [{ nodeId: offer.nodeId, owner: offer.owner }],
          request: {
            network: offer.network,
            asset: offer.mint,
            maxAtomic: '1000',
            maxTokens: 64,
          },
          session: policy,
        },
      },
      role: {
        role: P2P_ROLES.BUYER,
        buyer: offer.buyer,
        mint: offer.mint,
        rpcUrl: 'http://127.0.0.1:1',
      },
      endpoint: {},
      relayOnly: false,
      dependencies: {},
      diagnostics: () => {},
    }),
    { channelClock: made.f.options.now },
    policy,
    state,
  );
  const quote = await made.idle.quote(4);
  const asks = () => manager.checkChannel(quote, t.signal);
  const choice = cast<Parameters<typeof manager.inspectChannel>[0]>({
    ...offer,
    ...offer.prices,
  });
  const picks = () => manager.inspectChannel(choice, t.signal);
  assert.equal(state.opensSeller?.(offer.nodeId), false);
  await assert.rejects(asks(), { code: SESSION_CODES.STATUS_UNKNOWN });
  assert.equal((await picks()).blocker, SESSION_CODES.STATUS_UNKNOWN);
  state.opensSeller = () => true;
  assert.equal(await asks(), false);
  assert.equal((await picks()).blocker, null);
});
