import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { keyCharges } from '@gyblos/buyer/session-key-proof';
import { makeManager } from '@gyblos/buyer/session-manager';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';

import { adoptedPool } from './support/adopted-pool';
import { sessionRig } from './support/batch-session';
import { closedChannelRig } from './support/closed-channel';
import { settlementHistory } from './support/settlement-observation';

void test('an API key charge settled on a legacy channel is confirmed after that seller leaves the pool', async (t) => {
  const { f, buyer, request, signal } = await adoptedPool(
    t,
    [],
    CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  );
  assert.ok(await buyer.settle(signal));
  assert.equal((await f.options.inspect()).length, 0);
  await buyer.execute(await f.offers[1]!.quote(1), f.offers[1]!.input, signal);
  const legacy = JSON.parse(await readFile(f.paths.legacy.state, 'utf8')) as {
    requests: Record<string, { requestDigest: string; maxAtomic: string }>;
  };
  const target = legacy.requests[request.requestId];
  assert.ok(target);
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = join(f.a.root, 'multi');
  t.after(() => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
  });
  const manager = reviewManager(f.a.terms.buyerNodeId, f.options.policy);
  t.after(manager.close);
  const charge = await manager.confirmKeyCharge(
    {
      sellerNodeId: f.a.terms.sellerNodeId,
      requestId: request.requestId,
      requestDigest: target.requestDigest,
      executionDigest: target.requestDigest,
      maxAtomic: target.maxAtomic,
    },
    {
      network: f.a.terms.network,
      mint: f.a.terms.mint,
      payer: f.a.terms.buyer,
    },
    AbortSignal.timeout(3000),
  );
  assert.equal(charge, '40');
});

function reviewManager(
  buyerNodeId: string,
  policy: {
    depositAtomic: string;
    lifetimeMs: number;
    withdrawDelaySeconds: number;
  },
  options: Parameters<typeof makeManager>[1] = {},
) {
  return makeManager(
    reviewContext(buyerNodeId),
    options,
    {
      depositAtomic: policy.depositAtomic,
      lifetimeMs: policy.lifetimeMs,
      withdrawDelaySeconds: policy.withdrawDelaySeconds,
    } as Parameters<typeof makeManager>[2],
    {
      selections: new Map(),
      sending: new Map(),
    } as Parameters<typeof makeManager>[3],
  );
}

function reviewContext(buyerNodeId: string) {
  return {
    endpoint: { id: () => ({ toString: () => buyerNodeId }) },
    prepared: {
      config: {
        discovery: undefined,
        sellers: [],
        request: { maxAtomic: '1000' },
      },
    },
    role: { rpcUrl: 'http://127.0.0.1:1' },
    relayOnly: false,
    dependencies: {},
  } as unknown as Parameters<typeof makeManager>[0];
}

void test('key reviews reuse the same opening proof only for the current buyer manager', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  const old = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = rig.root;
  t.after(() => {
    if (old === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = old;
  });
  await rig.open();
  await rig.buyer.begin(rig.request(1));
  await rig.seller().reserve(rig.request(1), rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(rig.request(1).requestId, '40');
  const voucher = await rig.buyer.approve(bill, '40');
  await rig.seller().accept(bill, voucher, rig.terms.buyerNodeId);
  const close = await rig.seller().close();
  const history = await settlementHistory(rig.buyerOptions.paths, close);
  assert.ok(history);
  let reads = 0;
  let listings = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body));
    if (method === 'getTransaction' && params[1].encoding === 'base64') reads++;
    if (method === 'getSignaturesForAddress') listings++;
    return history.fetcher(url, init);
  });
  const { terms } = rig;
  const request = rig.request(1);
  for (const expected of [1, 2]) {
    const manager = reviewManager(
      terms.buyerNodeId,
      {
        ...terms,
        lifetimeMs: 3600000,
      },
      {
        pool: async () => {
          throw new Error('Synthetic pool unavailable');
        },
      },
    );
    t.after(manager.close);
    for (let i = 0; i < 2; i++) {
      const charge = await manager.confirmKeyCharge(
        {
          ...request,
          executionDigest: request.requestDigest,
          sellerNodeId: terms.sellerNodeId,
        },
        { network: terms.network, mint: terms.mint, payer: terms.buyer },
        t.signal,
      );
      assert.equal(charge, '40');
    }
    assert.equal(listings, 2 * expected);
    assert.equal(reads, expected);
  }
});

void test('a key charge is proven by reconciling its own seller only', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  const old = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = rig.root;
  t.after(() => {
    if (old === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = old;
  });
  await rig.open();
  const { terms } = rig;
  const request = rig.request(1);
  const asked: (string | undefined)[] = [];
  const { confirmKeyCharge } = keyCharges(
    reviewContext(terms.buyerNodeId),
    { observeSettlement: async () => undefined },
    false,
    async (_signal, sellerNodeId) => asked.push(sellerNodeId),
  );
  const charge = await confirmKeyCharge(
    {
      ...request,
      executionDigest: request.requestDigest,
      sellerNodeId: terms.sellerNodeId,
    },
    { network: terms.network, mint: terms.mint, payer: terms.buyer },
    AbortSignal.timeout(1000),
  ).catch(() => undefined);
  assert.equal(charge, undefined);
  assert.deepEqual(asked, [terms.sellerNodeId]);
});

for (const listed of [true, false])
  void test(`an API key charge on a closed channel is confirmed when its seller is ${listed ? 'still in' : 'no longer in'} the pool`, async (t) => {
    const { f, buyer } = await closedChannelRig(t, 1);
    const { terms, seller, observeAt } = f.a;
    const paths = batchPoolChannelPaths(f.paths, terms.sellerNodeId);
    const old = process.env.GYBLOS_HOME;
    process.env.GYBLOS_HOME = join(f.a.root, 'multi');
    t.after(() => {
      if (old === undefined) delete process.env.GYBLOS_HOME;
      else process.env.GYBLOS_HOME = old;
    });
    await seller().close();
    await buyer.reconcileNow(terms.sellerNodeId, t.signal);
    await buyer.close();
    if (!listed) {
      const pool: unknown = JSON.parse(await readFile(f.paths.state, 'utf8'));
      assert.ok(pool && typeof pool === 'object');
      await writeFile(f.paths.state, JSON.stringify({ ...pool, entries: [] }), {
        mode: 0o600,
      });
    }
    assert.equal((await f.options.inspect()).length, listed ? 1 : 0);
    const { requests } = JSON.parse(await readFile(paths.state, 'utf8')) as {
      requests: Record<string, { requestDigest: string; maxAtomic: string }>;
    };
    const [requestId, asked] = Object.entries(requests)[0]!;
    const { confirmKeyCharge } = keyCharges(
      reviewContext(terms.buyerNodeId),
      { observeSettlement: async (channelId) => observeAt(paths, channelId) },
      false,
      async () => undefined,
    );
    const charge = await confirmKeyCharge(
      {
        requestId,
        requestDigest: asked.requestDigest,
        executionDigest: asked.requestDigest,
        maxAtomic: asked.maxAtomic,
        sellerNodeId: terms.sellerNodeId,
      },
      { network: terms.network, mint: terms.mint, payer: terms.buyer },
      AbortSignal.timeout(3000),
    ).catch(() => undefined);
    assert.equal(charge, '40');
  });
