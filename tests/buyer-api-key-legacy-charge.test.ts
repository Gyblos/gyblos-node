import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { makeManager } from '@gyblos/buyer/session-manager';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';

import { adoptedPool } from './support/adopted-pool';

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
  const context = {
    endpoint: { id: () => ({ toString: () => f.a.terms.buyerNodeId }) },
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
  const manager = makeManager(
    context,
    {} as Parameters<typeof makeManager>[1],
    {
      depositAtomic: f.options.policy.depositAtomic,
      lifetimeMs: f.options.policy.lifetimeMs,
      withdrawDelaySeconds: f.options.policy.withdrawDelaySeconds,
    } as Parameters<typeof makeManager>[2],
    {
      selections: new Map(),
      sending: new Map(),
    } as Parameters<typeof makeManager>[3],
  );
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
