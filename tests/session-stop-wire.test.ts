import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { bounded } from '@gyblos/node/operation';
import { canonicalJson } from '@gyblos/protocol';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  ControlFrameReader,
  encodeControlFrame,
} from '@gyblos/protocol/control-framing';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import {
  parseSessionStopReply,
  parseSessionStopRequest,
  SESSION_STOP,
  type SessionStopTarget,
} from '@gyblos/protocol/session-stop';
import { createBatchChannelClient } from '@gyblos/transport-iroh/batch-client';
import type { BatchChannelService } from '@gyblos/transport-iroh/batch-server';
import { createSessionStopClient } from '@gyblos/transport-iroh/batch-stop-client';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { batchDeferred } from './support/batch-deferred';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';
import { until } from './support/rpc-route';

interface Vector {
  alpn: string;
  request: SessionStopTarget;
  canonicalRequest: string;
  requestSha256: string;
  requestFrameHex: string;
  stoppedFrameHex: string;
  notRunningFrameHex: string;
}

const vector: Vector = JSON.parse(
  await readFile(
    new URL(
      import.meta.resolve('@gyblos/protocol/vectors/session-stop-v1.json'),
    ),
    'utf8',
  ),
);

function decoded(hex: string): unknown {
  const reader = new ControlFrameReader(SESSION_STOP.frameBytes);
  reader.push(Buffer.from(hex, 'hex'));
  return reader.finish();
}

void test('the stop notice keeps its protocol name and canonical frames', () => {
  assert.equal(SESSION_STOP.alpn, vector.alpn);
  const request = parseSessionStopRequest(vector.request);
  assert.equal(canonicalJson(request), vector.canonicalRequest);
  assert.equal(
    createHash('sha256').update(vector.canonicalRequest).digest('hex'),
    vector.requestSha256,
  );
  assert.equal(
    Buffer.from(encodeControlFrame(request, SESSION_STOP.frameBytes)).toString(
      'hex',
    ),
    vector.requestFrameHex,
  );
  assert.equal(
    parseSessionStopReply(decoded(vector.stoppedFrameHex)).stopped,
    true,
  );
  assert.equal(
    parseSessionStopReply(decoded(vector.notRunningFrameHex)).stopped,
    false,
  );
});

void test('the stop notice refuses unknown fields, versions and identifiers', () => {
  for (const change of [
    { extra: 1 },
    { version: 2 },
    { requestId: 'zz' },
    { channelId: 7 },
  ])
    assert.throws(() =>
      parseSessionStopRequest({ ...vector.request, ...change }),
    );
  assert.throws(() => parseSessionStopReply({ version: 1, stopped: 'yes' }));
});

async function native(
  t: TestContext,
  stop?: BatchChannelService['stop'],
  alpns: readonly string[] = [BATCH_CHANNEL.alpn, SESSION_STOP.alpn],
  exchange: BatchChannelService['exchange'] = () =>
    assert.fail('no paid request'),
) {
  const seller = await endpoint(undefined, alpns);
  const buyer = await endpoint(undefined, [BATCH_CHANNEL.alpn]);
  const server = serveIroh(
    seller,
    'http://127.0.0.1:1',
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    { exchange, stop },
  );
  const sellerId = seller.id().toString();
  const clients = [0, 1].map(() =>
    createSessionStopClient(buyer, seller.addr(), sellerId),
  );
  const paid = [0, 1].map(() =>
    createBatchChannelClient(buyer, seller.addr(), sellerId),
  );
  t.after(async () => {
    for (const client of clients) client.close();
    for (const client of paid) await client.close();
    await buyer.close();
    await server.close();
  });
  return {
    buyer,
    client: clients[0]!,
    returned: clients[1]!,
    first: paid[0]!,
    second: paid[1]!,
  };
}

void test(
  'the seller learns who asks to stop from the connection, not from the notice',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const seen: [SessionStopTarget, string][] = [];
    const { buyer, client } = await native(t, (target, peer) => {
      seen.push([target, peer]);
      return seen.length > 1;
    });
    assert.equal(await within(client.stop(vector.request)), false);
    assert.equal(await within(client.stop(vector.request)), true);
    const expected = [vector.request, buyer.id().toString()];
    assert.deepEqual(seen, [expected, expected]);
  },
);

void test(
  'a seller that does not know the stop protocol refuses only that connection',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { client } = await native(t, undefined, [BATCH_CHANNEL.alpn]);
    const started = performance.now();
    await assert.rejects(within(client.stop(vector.request)));
    assert.ok(performance.now() - started < 3000);
  },
);

void test(
  'a buyer that comes back sends its notice although its earlier connection never closed',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { client, returned } = await native(t, () => true);
    assert.equal(await within(client.stop(vector.request)), true);
    assert.equal(await within(returned.stop(vector.request)), true);
  },
);

for (const stopped of [true, false])
  void test(
    `a buyer that comes back ${stopped ? 'replaces the connection of its stopped answer' : 'never cuts an answer that was not stopped'}`,
    NATIVE_TEST_OPTIONS,
    async (t) => {
      const { channelId } = vector.request;
      const snapshot = (id: string): BatchChannelRequest => ({
        version: BATCH_CHANNEL.version,
        requestId: id.repeat(16),
        method: BATCH_METHODS.SNAPSHOT,
        params: { channelId },
      });
      const answering = batchDeferred<void>();
      t.after(() => answering.resolve());
      let calls = 0;
      const { client, first, second } = await native(
        t,
        () => stopped,
        undefined,
        async (_request, _peer, signal) => {
          if (++calls === 1) await bounded(answering.promise, signal);
          return {
            snapshot: {
              channelId,
              state: SESSION_STATES.OPEN,
              expiresAt: 1,
              cumulativeAtomic: '0',
              reservedAtomic: '0',
            },
          };
        },
      );
      const answer = first.exchange(snapshot('ab'));
      answer.catch(() => undefined);
      await until(() => calls === 1);
      assert.equal(await within(client.stop(vector.request)), stopped);
      const next = within(second.exchange(snapshot('cd')));
      if (stopped) {
        assert.ok((await next).result);
        await assert.rejects(answer);
        return;
      }
      await assert.rejects(next);
      answering.resolve();
      assert.ok((await within(answer)).result);
    },
  );
