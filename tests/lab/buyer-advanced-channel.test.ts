import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { BUYER_SELECTION, PAID_BUYER_CODES } from '@gyblos/buyer/constants';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { batchSessionPathsIn, rolePathIn } from '@gyblos/config';
import {
  BUYER_ROUTING_CODES,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
import {
  BATCH_CHANNEL_STATUS,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { HTTP_MULTI_METHODS } from '../support/http-multiseller-constants';
import {
  httpMultisellerHost,
  type HttpMultisellerHost,
} from '../support/http-multiseller-host';
import {
  httpMultiAnswer,
  httpMultiChat,
  httpMultiError,
} from '../support/http-multiseller-http';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { buyerClient } from '../support/session-product-client';
import { sessionProductHost } from '../support/session-product-host';

const paths = () => batchSessionPathsIn(process.env, P2P_ROLES.BUYER);

async function firstChannel(host: HttpMultisellerHost) {
  const [a] = host.sellers;
  let listed: string | undefined = a!.role.nodeId;
  const list = host.index.storage.list.bind(host.index.storage);
  host.index.storage.list = async (query) =>
    (await list(query)).filter(
      (row) => listed === undefined || row.nodeId === listed,
    );
  httpMultiAnswer(await httpMultiChat(host), 0);
  const stored = await inspectBatchSession(paths());
  assert.ok(stored?.snapshot.channelId);
  return {
    stored,
    channelId: stored.snapshot.channelId,
    listAll() {
      listed = undefined;
    },
  };
}

void test(
  'Auto routing retires a channel its seller settled early and continues with another seller without an error or a new prompt',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const host = await httpMultisellerHost(undefined, null);
    t.after(host.close);
    const [a, b] = host.sellers;
    const first = await firstChannel(host);
    host.ledger.advanced.add(first.channelId);
    first.listAll();
    httpMultiAnswer(await httpMultiChat(host), 1);
    assert.deepEqual(
      host.ledger.calls.map((call) => [call.seller, call.type]),
      [
        [a!.role.nodeId, 'deposit'],
        [b!.role.nodeId, 'deposit'],
      ],
    );
    const stored = await inspectBatchSession(paths());
    assert.equal(stored?.terms.sellerNodeId, b!.role.nodeId);
    assert.equal(
      stored?.priorSpentAtomic,
      first.stored.snapshot.cumulativeAtomic,
    );
    const record = JSON.parse(await readFile(paths().state, 'utf8'));
    assert.equal(record.history.length, 1);
    assert.equal(record.history[0].channelId, first.channelId);
    assert.equal(record.history[0].retired, true);
    assert.equal(record.history[0].settlement, null);
    httpMultiAnswer(await httpMultiChat(host), 1);
    assert.equal(host.ledger.calls.length, 2);
    assert.equal((await a!.health()).generations, 1);
  },
);

void test(
  'a pinned seller keeps its seller after an early settlement, retires the channel and fails unsent while that seller refuses a new one',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const request = globalThis.fetch;
    const host = await sessionProductHost();
    t.after(host.close);
    const { ask } = await buyerClient(host, request);
    const first = await ask(64);
    assert.equal(first.status, 200, await first.clone().text());
    const stored = await inspectBatchSession(paths());
    assert.ok(stored?.snapshot.channelId);
    const path = rolePathIn(
      process.env,
      P2P_ROLES.BUYER,
      BUYER_SELECTION.configFile,
    );
    const config: BuyerSelectionConfig = JSON.parse(
      await readFile(path, 'utf8'),
    );
    config.pinnedNodeId = stored.terms.sellerNodeId;
    await writeFile(path, JSON.stringify(config));
    const original = host.finance.observeChannel;
    host.finance.observeChannel = async (...args) =>
      args[2] === stored.snapshot.channelId
        ? BATCH_CHANNEL_STATUS.ADVANCED
        : original(...args);
    await host.restartBuyer();
    const calls = [...host.finance.calls];
    const attempts = host.engine.attempts();
    for (let attempt = 0; attempt < 2; attempt++) {
      const refused = await ask(64);
      const reply = await refused.json();
      assert.equal(reply.error?.code, BUYER_ROUTING_CODES.BUSY);
      assert.equal(reply.error[BUYER_API.NEVER_SENT_FIELD], true);
    }
    assert.deepEqual(host.finance.calls, calls);
    assert.equal(host.engine.attempts(), attempts);
    const replacement = await inspectBatchSession(paths());
    assert.equal(replacement?.terms.sellerNodeId, stored.terms.sellerNodeId);
    assert.equal(replacement?.pending, false);
    assert.equal(
      replacement?.priorSpentAtomic,
      stored.snapshot.cumulativeAtomic,
    );
    const record = JSON.parse(await readFile(paths().state, 'utf8'));
    assert.equal(record.history[0].channelId, stored.snapshot.channelId);
    assert.equal(record.history[0].retired, true);
  },
);

void test(
  'a genuine uncertain payment still blocks every seller when its channel was also settled early',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const host = await httpMultisellerHost(undefined, null);
    t.after(host.close);
    const [a, b] = host.sellers;
    const first = await firstChannel(host);
    await a!.call(HTTP_MULTI_METHODS.ACK, true);
    const lost = await httpMultiChat(host);
    assert.ok(lost.response.status >= 400);
    host.ledger.advanced.add(first.channelId);
    first.listAll();
    httpMultiError(await httpMultiChat(host), PAID_BUYER_CODES.UNRESOLVED);
    assert.deepEqual(
      host.ledger.calls.map((call) => [call.seller, call.type]),
      [[a!.role.nodeId, 'deposit']],
    );
    assert.equal((await b!.health()).generations, 0);
    const record = JSON.parse(await readFile(paths().state, 'utf8'));
    assert.equal(record.channelId, first.channelId);
    assert.equal(record.history, undefined);
  },
);

void test(
  'with several channels the request moves to the seller that already holds a usable channel, without a new deposit',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const host = await httpMultisellerHost();
    t.after(host.close);
    const [a, b] = host.sellers;
    httpMultiAnswer(await httpMultiChat(host), 0);
    await host.restart(b!.role.nodeId);
    httpMultiAnswer(await httpMultiChat(host), 1);
    await host.restart(a!.role.nodeId);
    const entry = (await host.inspect()).find(
      (row) => row.terms.sellerNodeId === a!.role.nodeId,
    );
    assert.ok(entry?.stored?.snapshot.channelId);
    host.ledger.advanced.add(entry.stored.snapshot.channelId);
    const calls = host.ledger.calls.map((call) => [call.seller, call.type]);
    httpMultiAnswer(await httpMultiChat(host), 1);
    httpMultiAnswer(await httpMultiChat(host), 1);
    assert.deepEqual(
      host.ledger.calls.map((call) => [call.seller, call.type]),
      calls,
    );
    assert.deepEqual(calls, [
      [a!.role.nodeId, 'deposit'],
      [b!.role.nodeId, 'deposit'],
    ]);
    assert.equal((await a!.health()).generations, 1);
  },
);

for (const pinned of [false, true])
  void test(
    `a ${pinned ? 'pinned' : 'single Auto'} seller that settles early twice gets one replacement deposit and no second one`,
    { skip: NATIVE_CAPABILITY.transportSkip },
    async (t) => {
      const request = globalThis.fetch;
      const host = await sessionProductHost();
      t.after(host.close);
      const { ask } = await buyerClient(host, request);
      const settleEarly = async () => {
        const stored = await inspectBatchSession(paths());
        assert.ok(stored?.snapshot.channelId);
        const { channelId, cumulativeAtomic } = stored.snapshot;
        advanced.add(channelId);
        host.finance.settled.set(channelId, {
          channelId,
          chargedAtomic: cumulativeAtomic,
          refundedAtomic: String(
            BigInt(stored.terms.depositAtomic) - BigInt(cumulativeAtomic),
          ),
          transaction: 'syntheticConfirmedClose',
        });
        return stored;
      };
      const advanced = new Set<string>();
      const original = host.finance.observeChannel;
      host.finance.observeChannel = async (...args) =>
        advanced.has(args[2])
          ? BATCH_CHANNEL_STATUS.ADVANCED
          : original(...args);
      const path = rolePathIn(
        process.env,
        P2P_ROLES.BUYER,
        BUYER_SELECTION.configFile,
      );
      const config: BuyerSelectionConfig = JSON.parse(
        await readFile(path, 'utf8'),
      );
      if (pinned) config.pinnedNodeId = config.sellers[0]!.nodeId;
      await writeFile(path, JSON.stringify(config));
      await host.restartBuyer();
      const first = await ask(64);
      assert.equal(first.status, 200, await first.clone().text());
      const original1 = await settleEarly();
      const replaced = await ask(64);
      assert.equal(replaced.status, 200, await replaced.clone().text());
      assert.equal(
        host.finance.calls.filter((call) => call === 'deposit').length,
        2,
      );
      const second = await settleEarly();
      assert.notEqual(second.snapshot.channelId, original1.snapshot.channelId);
      const calls = [...host.finance.calls];
      const attempts = host.engine.attempts();
      for (const code of [
        SESSION_CODES.CLOSED,
        pinned ? SESSION_CODES.CLOSED : SELLER_SELECTION_CODES.NO_CANDIDATES,
      ]) {
        const refused = await ask(64);
        const reply = await refused.json();
        assert.equal(reply.error?.code, code);
        assert.equal(reply.error[BUYER_API.NEVER_SENT_FIELD], true);
      }
      assert.deepEqual(host.finance.calls, calls);
      assert.equal(host.engine.attempts(), attempts);
    },
  );
