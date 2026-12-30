import assert from 'node:assert/strict';
import { test } from 'node:test';

import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import type { Listing } from '@gyblos/gateway/contract';
import * as gateway from '@gyblos/gateway/host';
import { FREE_CREDIT, REASONING_LEVELS } from '@gyblos/protocol/constants';
import { signFreeCreditGrant } from '@gyblos/protocol/free-credit';
import { publicAddressFromHex } from '@gyblos/protocol/public-validation';

import { batchDeferred } from './support/batch-deferred';
import { grantKey } from './support/free-credit-protocol-keys';

const target = WELCOME_NODES[0];
const buyer = 'f'.repeat(64);

void test('only signed opt-in, priced, exact campaign listings qualify for a shared promotion', () => {
  const row = {
    modelId: target.id,
    quantization: null,
    variant: null,
    reasoning: [REASONING_LEVELS.OFF],
    pricing: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '1' },
  };
  const policy = (...eligible: boolean[]) => ({
    maxConcurrentRequests: 2,
    offers: eligible.map((acceptsGyblosCredits) => ({
      maxConcurrentRequests: 1,
      acceptsGyblosCredits,
    })),
  });
  const sibling = { ...row, modelId: 'elsewhere' };
  const list = (
    entry: Listing['models'][number],
    nodeId: string = target.node,
  ) =>
    gateway.offersFrom(
      [],
      [{ nodeId, models: [entry], policy: policy(true) }],
      true,
    );
  const listing = { nodeId: target.node, models: [sibling, row] };
  assert.deepEqual(gateway.offersFrom([], [listing], true), []);
  assert.deepEqual(
    gateway.offersFrom([], [{ ...listing, policy: policy(true, false) }], true),
    [],
  );
  assert.deepEqual(
    gateway.offersFrom(
      [],
      [{ ...listing, policy: policy(false, true) }],
      true,
    )[0]?.priceCeilings,
    row.pricing,
  );
  assert.deepEqual(list(row, buyer), []);
  assert.deepEqual(list(sibling), []);
  assert.deepEqual(
    list({
      ...row,
      pricing: { ...row.pricing, outputAtomicPerMtok: '0' },
    }),
    [],
  );
  assert.deepEqual(
    list(row).map((item) => [item.id, item.trial]),
    [[target.id, true]],
  );
  const free = {
    id: target.id,
    node: buyer,
    quantization: null,
    variant: null,
  };
  assert.deepEqual(
    gateway.offersFrom(
      [free],
      [{ nodeId: target.node, models: [row], policy: policy(true) }],
      true,
    ),
    [],
  );
});

async function credit(valueUsdMicros: number, byte: string) {
  const grant = await signFreeCreditGrant(
    {
      version: FREE_CREDIT.version,
      grantId: byte.repeat(FREE_CREDIT.idBytes),
      buyer: publicAddressFromHex(buyer),
      valueUsdMicros,
      issuedAt: Date.now(),
    },
    grantKey.signer,
    grantKey.address,
  );
  return { grant, valueUsdMicros };
}

void test('delegated credit follows its own one-use local request when the second arrives first', async () => {
  const pool = gateway.sharedPromotions(buyer);
  const a = await credit(123, '12');
  const b = await credit(456, '34');
  const wait = batchDeferred<void>();
  const ids = new Set<string>();
  const send = (balance: typeof a, first: boolean) =>
    pool.send(target.id, balance, async (id) => {
      ids.add(id);
      if (first) await wait.promise;
      try {
        assert.deepEqual(pool.take(id, target.id), balance);
        assert.throws(() => pool.take(id, target.id));
        return Response.json({});
      } finally {
        wait.resolve();
      }
    });
  const replies = await Promise.all([send(a, true), send(b, false)]);
  assert.equal(ids.size, 2);
  assert.ok(replies.every((reply) => reply.ok));
  assert.equal(pool.take(undefined, target.id), undefined);
});

void test('delegated credit rejects invalid balances and cannot survive a wrong model, another buyer or an aborted loopback', async () => {
  const pool = gateway.sharedPromotions(buyer);
  const balance = await credit(100, '12');
  const invalid = async () => assert.fail('invalid grant reached loopback');
  const other = gateway.sharedPromotions('a'.repeat(64));
  assert.equal((await other.send(target.id, balance, invalid)).status, 400);
  for (const bad of [
    { ...balance, grant: 'invalid' },
    { ...balance, valueUsdMicros: 0 },
    { ...balance, valueUsdMicros: 101 },
    { ...balance, valueUsdMicros: 1.2 },
    { ...balance, unexpected: true },
  ])
    assert.equal((await pool.send(target.id, bad, invalid)).status, 400);
  let last = '';
  await assert.rejects(
    pool.send(target.id, balance, async (id) => {
      last = id;
      throw Error('aborted');
    }),
    /aborted/,
  );
  assert.ok(last);
  assert.throws(() => pool.take(last, target.id));
  await pool.send(target.id, balance, async (id) => {
    assert.throws(() => pool.take(id, 'other'));
    assert.throws(() => pool.take(id, target.id));
    return Response.json({});
  });
});
