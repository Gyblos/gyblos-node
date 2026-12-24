import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buyerChannel } from '../support/buyer-channel';
import { HTTP_MULTI_METHODS } from '../support/http-multiseller-constants';
import { httpMultisellerHost } from '../support/http-multiseller-host';
import {
  httpMultiAnswer,
  httpMultiChat,
} from '../support/http-multiseller-http';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { buyerClient } from '../support/session-product-client';

void test(
  'delegated paid Auto opens a channel with the sole available seller and keeps the current channel open',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const request = globalThis.fetch;
    const host = await httpMultisellerHost(undefined, null);
    t.after(host.close);
    const a = host.sellers[0]!;
    const b = host.sellers[1]!;
    let listed = a.role.nodeId;
    const list = host.index.storage.list.bind(host.index.storage);
    host.index.storage.list = async (query) =>
      (await list(query)).filter((row) => row.nodeId === listed);
    const { ask } = await buyerClient(host, request, '100000');
    httpMultiAnswer(await httpMultiChat(host), 0);
    const original = await buyerChannel(a.role.nodeId);
    assert.ok(original?.snapshot.channelId);
    listed = b.role.nodeId;
    await a.call(HTTP_MULTI_METHODS.STOP);
    const delegated = await ask(64);
    assert.equal(delegated.status, 200, await delegated.clone().text());
    await delegated.arrayBuffer();
    assert.deepEqual(
      host.ledger.calls.map((call) => [call.seller, call.type]),
      [
        [a.role.nodeId, 'deposit'],
        [b.role.nodeId, 'deposit'],
      ],
    );
    assert.deepEqual(
      (await buyerChannel(a.role.nodeId))?.snapshot.channelId,
      original.snapshot.channelId,
    );
    assert.equal(host.ledger.settled.has(original.snapshot.channelId), false);
    httpMultiAnswer(await httpMultiChat(host), 1);
    assert.equal(host.ledger.calls.length, 2);
    assert.equal(
      (await buyerChannel(b.role.nodeId))?.terms.sellerNodeId,
      b.role.nodeId,
    );
  },
);
