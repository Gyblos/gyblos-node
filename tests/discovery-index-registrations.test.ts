import assert from 'node:assert/strict';
import test from 'node:test';

import { REGISTRATION_STATUS } from '@gyblos/discovery-index/constants';

import {
  CLIENT_IP,
  deny,
  expectError,
  INDEX_ORIGIN,
  indexNode,
} from './support/discovery-index-fixture';
import {
  ASSET,
  CHAIN_OWNER,
  enrollmentHarness,
  STORE_KINDS,
  type ChainAnswer,
} from './support/registration-fixture';

const publish = (signed: unknown) =>
  new Request(`${INDEX_ORIGIN}/v1/records`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': CLIENT_IP,
    },
    body: JSON.stringify({ record: signed }),
  });

const health = async (app: {
  fetch(request: Request): Promise<Response> | Response;
}) => (await app.fetch(new Request(`${INDEX_ORIGIN}/v1/health`))).json();

for (const kind of STORE_KINDS) {
  void test(`registrations (${kind}): a bound NodeId registers without an invite and may publish`, async (context) => {
    const harness = await enrollmentHarness(kind);
    if (!harness) return context.skip('node:sqlite unavailable');
    const seller = indexNode();
    await expectError(
      await harness.app.fetch(publish(await seller.catalog(1))),
      403,
      'PUBLISH_NOT_ALLOWED',
    );
    assert.deepEqual(await health(harness.app), {
      ok: true,
      records: 0,
      publish: 'registered',
    });
    const created = await harness.register(
      { nodeId: seller.nodeId },
      { 'Content-Type': 'application/json' },
      { country: 'CL' },
    );
    assert.equal(created.status, 201);
    assert.deepEqual(await created.json(), { ok: true, status: 'active' });
    assert.deepEqual(harness.registry.lookups, [seller.nodeId]);
    assert.equal(
      (await harness.app.fetch(publish(await seller.catalog(2)))).status,
      201,
    );
    const retry = await harness.register({ nodeId: seller.nodeId });
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { ok: true, status: 'active' });
    assert.equal(harness.registry.lookups.length, 1);
    if (harness.db) {
      const row = harness.db.raw
        .prepare(
          'SELECT owner, asset, country, status FROM discovery_registrations WHERE node_id = ?',
        )
        .get(seller.nodeId);
      assert.deepEqual(
        { ...row },
        {
          owner: CHAIN_OWNER,
          asset: ASSET,
          country: 'CL',
          status: 'active',
        },
      );
    }
  });

  void test(`registrations (${kind}): an unregistered NodeId or a chain outage refuses before admission`, async (context) => {
    let answer: ChainAnswer = 'missing';
    const harness = await enrollmentHarness(kind, { chain: () => answer });
    if (!harness) return context.skip('node:sqlite unavailable');
    const nodeId = indexNode().nodeId;
    await expectError(
      await harness.register({ nodeId }),
      403,
      'IDENTITY_NOT_REGISTERED',
    );
    answer = 'unavailable';
    await expectError(
      await harness.register({ nodeId }),
      503,
      'DISCOVERY_UNAVAILABLE',
    );
    answer = 'other-node';
    await expectError(
      await harness.register({ nodeId }),
      503,
      'DISCOVERY_UNAVAILABLE',
    );
    answer = 'bound';
    assert.equal((await harness.register({ nodeId })).status, 201);
    assert.equal(harness.registry.lookups.length, 4);
  });

  void test(`registrations (${kind}): a revoked NodeId stops publishing and only restore readmits it`, async (context) => {
    const harness = await enrollmentHarness(kind);
    if (!harness) return context.skip('node:sqlite unavailable');
    const seller = indexNode();
    await harness.register({ nodeId: seller.nodeId });
    assert.equal(
      (await harness.app.fetch(publish(await seller.catalog(1)))).status,
      201,
    );
    harness.setStatus(seller.nodeId, REGISTRATION_STATUS.REVOKED);
    await expectError(
      await harness.app.fetch(publish(await seller.catalog(2))),
      403,
      'PUBLISH_NOT_ALLOWED',
    );
    const lookups = harness.registry.lookups.length;
    await expectError(
      await harness.register({ nodeId: seller.nodeId }),
      403,
      'NODE_REVOKED',
    );
    assert.equal(harness.registry.lookups.length, lookups);
    harness.setStatus(seller.nodeId, REGISTRATION_STATUS.ACTIVE);
    assert.equal((await harness.register({ nodeId: seller.nodeId })).status, 200);
    assert.equal(
      (await harness.app.fetch(publish(await seller.catalog(3)))).status,
      201,
    );
  });
}

void test('registrations: malformed bodies, oversized bodies and the publish limit refuse', async () => {
  const harness = (await enrollmentHarness('memory'))!;
  const nodeId = indexNode().nodeId;
  for (const body of [
    'not json',
    [],
    {},
    { nodeId, extra: 1 },
    { nodeId: nodeId.toUpperCase() },
    { nodeId: 7 },
  ])
    await expectError(
      await harness.register(body),
      400,
      'INVALID_REGISTRATION',
    );
  await expectError(
    await harness.register({ nodeId }, { 'Content-Type': 'text/plain' }),
    400,
    'INVALID_REGISTRATION',
  );
  await expectError(
    await harness.register(
      JSON.stringify({ nodeId, pad: 'x'.repeat(600) }),
    ),
    413,
    'PAYLOAD_TOO_LARGE',
  );
  assert.equal(harness.registry.lookups.length, 0);
  const stored = await enrollmentHarness('sqlite-d1');
  if (stored) {
    assert.equal(
      (
        await stored.register({ nodeId }, undefined, { country: 'Chile' })
      ).status,
      201,
    );
    const row = stored
      .db!.raw.prepare(
        'SELECT country FROM discovery_registrations WHERE node_id = ?',
      )
      .get(nodeId);
    assert.deepEqual({ ...row }, { country: null });
  }
  const limited = (await enrollmentHarness('memory', { limiter: deny }))!;
  await expectError(await limited.register({ nodeId }), 429, 'RATE_LIMITED');
  assert.equal(limited.registry.lookups.length, 0);
});

void test('registrations: no registry or no store answers 503, and the allowlist still publishes', async () => {
  const withoutRegistry = (await enrollmentHarness('memory', {
    registry: undefined,
  }))!;
  await expectError(
    await withoutRegistry.register({ nodeId: indexNode().nodeId }),
    503,
    'DISCOVERY_UNAVAILABLE',
  );
  const closed = (await enrollmentHarness('memory', {
    registrations: undefined,
  }))!;
  await expectError(
    await closed.register({ nodeId: indexNode().nodeId }),
    503,
    'DISCOVERY_UNAVAILABLE',
  );
  await expectError(
    await closed.app.fetch(publish(await indexNode().catalog(1))),
    503,
    'DISCOVERY_UNAVAILABLE',
  );
  assert.deepEqual(await health(closed.app), {
    ok: true,
    records: 0,
    publish: 'closed',
  });
  const listed = indexNode();
  const broken = {
    admit: async () => {
      throw new Error('no table');
    },
    status: async () => {
      throw new Error('no table');
    },
    active: async (): Promise<boolean> => {
      throw new Error('no table');
    },
    registered: async () => {
      throw new Error('no table');
    },
  };
  const harness = (await enrollmentHarness('memory', {
    registrations: broken,
    publishers: { mode: 'allowlist', nodeIds: new Set([listed.nodeId]) },
  }))!;
  assert.equal(
    (await harness.app.fetch(publish(await listed.catalog(1)))).status,
    201,
  );
  await expectError(
    await harness.app.fetch(publish(await indexNode().catalog(1))),
    503,
    'DISCOVERY_UNAVAILABLE',
  );
  assert.deepEqual(await health(harness.app), {
    ok: true,
    records: 1,
    publish: 'allowlist',
  });
});
