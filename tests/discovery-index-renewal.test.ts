import assert from 'node:assert/strict';

import type { SignedPublicV2 } from '@gyblos/protocol/control-types';

import {
  eachStorage,
  expectError,
  indexNode,
  MODEL,
  T0,
  type IndexHarness,
} from './support/discovery-index-fixture';

const NEXT = 'qwen4-35b-a3b';

async function accept(index: IndexHarness, record: SignedPublicV2) {
  assert.equal((await index.publish(record)).status, 201);
}

async function listed(index: IndexHarness) {
  const read = async (model: string) =>
    (await index.sellers(`model=${model}`)).body.sellers;
  const network = await (await index.call('/v1/network')).json();
  const models = await (await index.call('/v1/models')).json();
  return {
    current: await read(MODEL),
    next: await read(NEXT),
    states: network.nodes.map((node: { state: string; models: string[] }) => [
      node.state,
      node.models,
    ]),
    models: models.models.map((model: { id: string }) => model.id),
  };
}

async function online(index: IndexHarness) {
  const node = indexNode();
  const catalog = node.catalog(1);
  const presence = await node.presence(2, catalog);
  await accept(index, catalog);
  await accept(index, presence);
  return { node, catalog, presence };
}

eachStorage(
  'a renewal keeps the previous listing until its presence arrives',
  async (index) => {
    const { node, catalog, presence } = await online(index);
    const before = {
      current: [{ catalog, presence }],
      next: [],
      states: [['online', [MODEL]]],
      models: [MODEL],
    };
    assert.deepEqual(await listed(index), before);
    const renewed = node.catalog(3, { models: [NEXT] });
    await accept(index, renewed);
    assert.deepEqual(await listed(index), before);
    const next = await node.presence(4, renewed);
    await accept(index, next);
    assert.deepEqual(await listed(index), {
      current: [],
      next: [{ catalog: renewed, presence: next }],
      states: [['online', [NEXT]]],
      models: [NEXT],
    });
  },
);

eachStorage(
  'only the newest catalog can be confirmed during a renewal',
  async (index) => {
    const { node, catalog, presence } = await online(index);
    const lost = node.catalog(3, { models: [NEXT] });
    const latest = node.catalog(4);
    await accept(index, lost);
    await accept(index, latest);
    for (const stale of [catalog, lost])
      await expectError(
        await index.publish(await node.presence(5, stale)),
        400,
        'UNKNOWN_CATALOG',
      );
    assert.deepEqual((await listed(index)).current, [{ catalog, presence }]);
    const confirmed = await node.presence(5, latest);
    await accept(index, confirmed);
    assert.deepEqual((await listed(index)).current, [
      { catalog: latest, presence: confirmed },
    ]);
    assert.deepEqual((await listed(index)).next, []);
  },
);

eachStorage(
  'a withdrawal during a renewal takes the seller off the list at once',
  async (index) => {
    const { node } = await online(index);
    const renewed = node.catalog(3, { models: [NEXT] });
    await accept(index, renewed);
    await accept(index, await node.withdrawal(4, renewed));
    const gone = {
      current: [],
      next: [],
      states: [['unpublished', []]],
      models: [],
    };
    assert.deepEqual(await listed(index), gone);
    await expectError(
      await index.publish(await node.presence(5, renewed)),
      400,
      'UNKNOWN_CATALOG',
    );
    const back = node.catalog(6);
    await accept(index, back);
    assert.deepEqual((await listed(index)).current, []);
    const presence = await node.presence(7, back);
    await accept(index, presence);
    assert.deepEqual((await listed(index)).current, [
      { catalog: back, presence },
    ]);
  },
);

eachStorage(
  'an unconfirmed renewal never extends the previous listing',
  async (index) => {
    const { node, presence } = await online(index);
    const at = presence.record.expiresAt;
    const renewed = node.catalog(3, { models: [NEXT], issuedAt: T0 + 1000 });
    await accept(index, renewed);
    index.clock.now = at - 1;
    assert.equal((await listed(index)).current.length, 1);
    index.clock.now = at;
    assert.deepEqual((await listed(index)).states, [['offline', []]]);
    const late = await node.presence(4, renewed, { issuedAt: at });
    await accept(index, late);
    assert.deepEqual((await listed(index)).next, [
      { catalog: renewed, presence: late },
    ]);
  },
);

eachStorage(
  'pruning keeps a renewal that still waits for its presence',
  async (index) => {
    const { node, catalog } = await online(index);
    index.clock.now = catalog.record.expiresAt - 90_000;
    await accept(
      index,
      await node.presence(3, catalog, { issuedAt: index.clock.now }),
    );
    const renewed = node.catalog(4, {
      models: [NEXT],
      issuedAt: index.clock.now,
    });
    await accept(index, renewed);
    await index.storage.prune(catalog.record.expiresAt);
    index.clock.now = catalog.record.expiresAt;
    const late = await node.presence(5, renewed, { issuedAt: index.clock.now });
    await accept(index, late);
    assert.deepEqual((await listed(index)).next, [
      { catalog: renewed, presence: late },
    ]);
    await index.storage.prune(renewed.record.expiresAt);
    assert.equal((await index.storage.state(node.nodeId))?.catalog, null);
  },
);

eachStorage(
  'a repeated catalog leaves the renewal that waits intact',
  async (index) => {
    const { node } = await online(index);
    const renewed = node.catalog(3);
    await accept(index, renewed);
    const stored = index.entries.at(-1)!;
    assert.equal(
      await index.storage.put({ ...stored, policy: 'synthetic' }),
      false,
    );
    const presence = await node.presence(4, renewed);
    await accept(index, presence);
    assert.deepEqual(
      (await index.sellers(`model=${MODEL}&policy=1`)).body.sellers,
      [{ catalog: renewed, presence }],
    );
  },
);
