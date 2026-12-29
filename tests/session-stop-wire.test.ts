import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import type { Connection } from '@number0/iroh';

import { bounded } from '@gyblos/node/operation';
import { canonicalJson } from '@gyblos/protocol';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { BATCH_STREAM } from '@gyblos/protocol/batch-stream';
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
import { SILENT_CONNECTIONS } from '@gyblos/transport-iroh/constants';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { batchDeferred } from './support/batch-deferred';
import { batchStreamFixture } from './support/batch-stream-fixture';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';
import { until } from './support/rpc-route';

const OTHER = 'ef'.repeat(16);
const LATE_SETTLE_MS = 200;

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
  const other = await endpoint(undefined, [BATCH_CHANNEL.alpn]);
  const server = serveIroh(
    seller,
    'http://127.0.0.1:1',
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    { exchange, stop, running: () => true },
  );
  const sellerId = seller.id().toString();
  const quiet = await endpoint(undefined, [BATCH_CHANNEL.alpn]);
  const clients = [buyer, buyer, other].map((peer) =>
    createSessionStopClient(peer, seller.addr(), sellerId),
  );
  const { issuedAt } = (await batchStreamFixture()).request.params.quote.offer;
  const dial = (from = buyer) =>
    from.connect(seller.addr(), [...Buffer.from(BATCH_CHANNEL.alpn)]);
  const used: Connection[] = [];
  const dialer = {
    id: () => buyer.id(),
    async connect() {
      const connection = await dial();
      used.push(connection);
      return connection;
    },
  };
  const paid = [0, 1].map(() =>
    createBatchChannelClient(dialer, seller.addr(), sellerId, {
      now: () => issuedAt,
    }),
  );
  t.after(async () => {
    for (const client of clients) client.close();
    for (const client of paid) await client.close();
    await buyer.close();
    await other.close();
    await quiet.close();
    await server.close();
  });
  return {
    buyer,
    other,
    quiet,
    client: clients[0]!,
    returned: clients[1]!,
    stranger: clients[2]!,
    first: paid[0]!,
    second: paid[1]!,
    dial,
    used,
  };
}

const snapshotOf = (channelId: string): BatchChannelRequest => ({
  version: BATCH_CHANNEL.version,
  requestId: OTHER,
  method: BATCH_METHODS.SNAPSHOT,
  params: { channelId },
});
const openChannel = (channelId: string) => ({
  snapshot: {
    channelId,
    state: SESSION_STATES.OPEN,
    expiresAt: 1,
    cumulativeAtomic: '0',
    reservedAtomic: '0',
  },
});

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

for (const [name, stops, kept] of [
  ['replaces the connection of its stopped answer', 'own', false],
  ['never cuts an answer that was not stopped', 'none', true],
  ['never cuts an answer for a notice about another request', 'other', true],
  ['never cuts an answer for a notice from another buyer', 'stranger', true],
  ['never cuts the answer after a stopped one', 'earlier', true],
] as const)
  void test(
    `a buyer that comes back ${name}`,
    NATIVE_TEST_OPTIONS,
    async (t) => {
      const { request, value, bill } = await batchStreamFixture();
      assert.ok(request.method === BATCH_METHODS.EXECUTE);
      const target = {
        channelId: request.params.channelId,
        requestId: request.params.requestId,
      };
      const snapshot = snapshotOf(target.channelId);
      const answers = [batchDeferred<void>(), batchDeferred<void>()];
      t.after(() => answers.forEach((answer) => answer.resolve()));
      let calls = 0;
      const { client, stranger, first, second } = await native(
        t,
        () => true,
        undefined,
        async ({ method }, _peer, signal, onDelta) => {
          if (method === BATCH_METHODS.EXECUTE) {
            await bounded(answers[calls++]!.promise, signal);
            await onDelta?.(value.text, BATCH_STREAM.events.DELTA);
            return { value, bill };
          }
          return openChannel(target.channelId);
        },
      );
      const answer = first.exchange(request);
      answer.catch(() => undefined);
      await until(() => calls === 1);
      const notice =
        stops === 'other' ? { ...target, requestId: OTHER } : target;
      if (stops === 'stranger') await within(stranger.stop(target));
      else if (stops !== 'none') await within(client.stop(notice));
      let current = answer;
      if (stops === 'earlier') {
        answers[0]!.resolve();
        await within(answer);
        current = first.exchange({ ...request, requestId: OTHER });
        await until(() => calls === 2);
      }
      const next = within(second.exchange(snapshot));
      if (!kept) {
        assert.ok((await next).result);
        await assert.rejects(answer);
        return;
      }
      await assert.rejects(next);
      for (const held of answers) held.resolve();
      assert.ok((await within(current)).result);
    },
  );

const { channelId } = vector.request;
const idleSeller = (t: TestContext) =>
  native(t, undefined, undefined, async () => openChannel(channelId));

for (const [name, closes] of [
  ['and closes', true],
  ['and stays open', false],
] as const)
  void test(
    `a late connection that sends nothing ${name} does not cut the connection the buyer is using`,
    NATIVE_TEST_OPTIONS,
    async (t) => {
      const { first, dial, used } = await idleSeller(t);
      const snapshot = snapshotOf(channelId);
      assert.ok((await within(first.exchange(snapshot))).result);
      const late: Connection[] = [];
      for (let index = 0; index < 3; index++) {
        const connection = await within(dial());
        late.push(connection);
        if (closes) connection.close(0n, []);
      }
      await delay(LATE_SETTLE_MS);
      assert.equal(used[0]!.closeReason(), null);
      assert.ok((await within(first.exchange(snapshot))).result);
      assert.equal(used.length, 1);
      assert.equal(late.length, 3);
    },
  );

void test(
  'a connection that sends a request replaces the idle one of the same buyer',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { first, second, used } = await idleSeller(t);
    const snapshot = snapshotOf(channelId);
    assert.ok((await within(first.exchange(snapshot))).result);
    assert.ok((await within(second.exchange(snapshot))).result);
    await within(used[0]!.closed());
    assert.equal(used[1]!.closeReason(), null);
  },
);

void test(
  'a buyer cannot keep more silent connections than the seller lets wait',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { first, dial, used } = await idleSeller(t);
    assert.ok((await within(first.exchange(snapshotOf(channelId)))).result);
    const silent: Connection[] = [];
    for (let late = 0; late < SILENT_CONNECTIONS.perBuyer; late++)
      silent.push(await within(dial()));
    await delay(LATE_SETTLE_MS);
    assert.equal(used[0]!.closeReason(), null);
    silent.push(await within(dial()));
    await within(used[0]!.closed());
    assert.ok(silent.every((each) => each.closeReason() === null));
  },
);

void test(
  'all buyers together cannot keep more silent connections than the seller lets wait',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { first, dial, used, other, quiet } = await idleSeller(t);
    assert.ok((await within(first.exchange(snapshotOf(channelId)))).result);
    const silent: Connection[] = [];
    for (const peer of [other, quiet])
      for (let late = 0; late <= SILENT_CONNECTIONS.total / 2; late++) {
        silent.push(await within(dial(peer)));
        await delay(LATE_SETTLE_MS / 4);
      }
    assert.equal(used[0]!.closeReason(), null);
    silent.push(await within(dial()));
    await within(used[0]!.closed());
    assert.ok(silent.every((each) => each.closeReason() === null));
  },
);
