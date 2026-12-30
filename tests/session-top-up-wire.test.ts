import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { canonicalJson } from '@gyblos/protocol';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { encodeControlFrame } from '@gyblos/protocol/control-framing';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { SESSION_STOP } from '@gyblos/protocol/session-stop';
import {
  parseSessionTopUpReply,
  parseSessionTopUpRequest,
  SESSION_TOP_UP,
  type SessionTopUp,
  type SessionTopUpRequest,
} from '@gyblos/protocol/session-top-up';
import type { BatchChannelService } from '@gyblos/transport-iroh/batch-server';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { batchDeferred } from './support/batch-deferred';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';
import { endpointProbe } from './support/relay-fixture';

interface Vector {
  alpn: string;
  request: SessionTopUpRequest;
  canonicalRequest: string;
  requestSha256: string;
  requestFrameHex: string;
  confirmedFrameHex: string;
  refusedFrameHex: string;
}

const vector: Vector = JSON.parse(
  await readFile(
    new URL(
      import.meta.resolve('@gyblos/protocol/vectors/session-top-up-v1.json'),
    ),
    'utf8',
  ),
);

void test('the recharge message keeps its protocol name and canonical frame', () => {
  assert.equal(SESSION_TOP_UP.alpn, vector.alpn);
  const request = parseSessionTopUpRequest(vector.request);
  assert.equal(canonicalJson(request), vector.canonicalRequest);
  assert.equal(
    createHash('sha256').update(vector.canonicalRequest).digest('hex'),
    vector.requestSha256,
  );
  assert.equal(
    Buffer.from(
      encodeControlFrame(request, SESSION_TOP_UP.requestBytes),
    ).toString('hex'),
    vector.requestFrameHex,
  );
});

void test('the recharge message refuses unknown fields, versions and malformed values', () => {
  const oversized = Buffer.alloc(SESSION_TOP_UP.transactionBytes + 1);
  for (const change of [
    { extra: 1 },
    { version: 2 },
    { channelId: 'zz' },
    { depositAtomic: 1 },
    { amountAtomic: '-1' },
    { amountAtomic: '01' },
    { transaction: '' },
    { transaction: 'not base64' },
    { transaction: oversized.toString('base64') },
  ])
    assert.throws(
      () => parseSessionTopUpRequest({ ...vector.request, ...change }),
      { code: SESSION_CODES.INVALID },
      JSON.stringify(Object.keys(change)),
    );
});

void test('the largest recharge message fits its frame', () => {
  const amount = '9'.repeat(20);
  assert.doesNotThrow(() =>
    encodeControlFrame(
      {
        ...vector.request,
        channelId: 'z'.repeat(44),
        depositAtomic: amount,
        amountAtomic: amount,
        transaction: Buffer.alloc(SESSION_TOP_UP.transactionBytes).toString(
          'base64',
        ),
      },
      SESSION_TOP_UP.requestBytes,
    ),
  );
});

void test('the buyer reads the confirmed total and the refusal of the seller', () => {
  const reply = (frameHex: string) =>
    parseSessionTopUpReply(
      JSON.parse(Buffer.from(frameHex, 'hex').subarray(4).toString()),
    );
  assert.equal(reply(vector.confirmedFrameHex), '1250000');
  assert.throws(() => reply(vector.refusedFrameHex), {
    code: SESSION_CODES.LIMIT,
    remote: true,
  });
});

void test('the buyer refuses a reply with other fields, versions or codes', () => {
  const { version } = SESSION_TOP_UP;
  const error = { code: SESSION_CODES.LIMIT };
  for (const reply of [
    null,
    [],
    { version },
    { version: 2, depositAtomic: '1' },
    { version, depositAtomic: 1 },
    { version, depositAtomic: '01' },
    { version, depositAtomic: '1', extra: 1 },
    { version, depositAtomic: '1', error },
    { version: 2, error },
    { version, error: { code: 'OTHER' } },
    { version, error: { ...error, message: 'x' } },
  ])
    assert.throws(
      () => parseSessionTopUpReply(reply),
      { code: SESSION_CODES.INVALID, remote: false },
      JSON.stringify(reply),
    );
});

async function native(
  t: TestContext,
  topUp?: BatchChannelService['topUp'],
  alpns: readonly string[] = [
    BATCH_CHANNEL.alpn,
    SESSION_STOP.alpn,
    SESSION_TOP_UP.alpn,
  ],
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
    {
      exchange: () => assert.fail('no paid request'),
      channelOpen: () => true,
      topUp,
      ...(alpns.includes(SESSION_BLOCKS.windowAlpn) && { blockWindow: 2 }),
    },
  );
  t.after(async () => {
    await buyer.close();
    await server.close();
  });
  return {
    buyerId: buyer.id().toString(),
    async send(frameHex: string) {
      const connection = await buyer.connect(seller.addr(), [
        ...Buffer.from(SESSION_TOP_UP.alpn),
      ]);
      const stream = await connection.openBi();
      await stream.send.writeAll([...Buffer.from(frameHex, 'hex')]);
      await stream.send.finish();
      const reply = await stream.recv.readToEnd(SESSION_TOP_UP.replyBytes);
      return Buffer.from(reply).toString('hex');
    },
  };
}

void test(
  'the seller learns who recharges from the connection and answers the confirmed total',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const seen: [SessionTopUp, string][] = [];
    const { buyerId, send } = await native(t, async (request, peer) => {
      seen.push([request, peer]);
      return '1250000';
    });
    assert.equal(
      await within(send(vector.requestFrameHex)),
      vector.confirmedFrameHex,
    );
    const { version, ...request } = vector.request;
    assert.equal(version, SESSION_TOP_UP.version);
    assert.deepEqual(seen, [[request, buyerId]]);
  },
);

void test(
  'a refused recharge answers its code and nothing else',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { send } = await native(t, async () =>
      sessionFail(SESSION_CODES.LIMIT),
    );
    assert.equal(
      await within(send(vector.requestFrameHex)),
      vector.refusedFrameHex,
    );
  },
);

void test(
  'a second connection is refused and never cuts the recharge in progress',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const entered = batchDeferred<void>();
    const release = batchDeferred<void>();
    t.after(() => release.resolve());
    let calls = 0;
    const { send } = await native(t, async () => {
      calls++;
      entered.resolve();
      await release.promise;
      return '1250000';
    });
    const first = send(vector.requestFrameHex);
    first.catch(() => undefined);
    await within(entered.promise);
    await assert.rejects(within(send(vector.requestFrameHex)));
    release.resolve();
    assert.equal(await within(first), vector.confirmedFrameHex);
    assert.equal(calls, 1);
  },
);

void test(
  'a malformed recharge never reaches the seller',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { send } = await native(t, () => assert.fail('must not be reached'));
    const malformed = Buffer.from(
      encodeControlFrame(
        { ...vector.request, version: 2 },
        SESSION_TOP_UP.requestBytes,
      ),
    ).toString('hex');
    await assert.rejects(within(send(malformed)));
  },
);

void test(
  'a seller that does not know the recharge protocol refuses only that connection',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { send } = await native(t, undefined, [BATCH_CHANNEL.alpn]);
    const started = performance.now();
    await assert.rejects(within(send(vector.requestFrameHex)));
    assert.ok(performance.now() - started < 3000);
  },
);

void test(
  'F06 a window seller negotiates native top-up alongside sequential execution',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { alpns } = endpointProbe({
      GYBLOS_RELAY_TOKEN: 'synthetic-session-relay-token-only-for-tests',
      PROBE_BATCH_SESSIONS: '1',
      PROBE_BLOCKS: '1',
      PROBE_WINDOW: '1',
      PROBE_HTTP: '0',
    });
    assert.ok(alpns?.includes(SESSION_BLOCKS.windowAlpn));
    assert.ok(alpns);
    assert.ok(alpns.includes(BATCH_CHANNEL.alpn));
    assert.ok(alpns.includes(SESSION_BLOCKS.alpn));
    const peers: string[] = [];
    const { buyerId, send } = await native(
      t,
      async (_request, peer) => {
        peers.push(peer);
        return '1250000';
      },
      alpns,
    );
    assert.equal(
      await within(send(vector.requestFrameHex)),
      vector.confirmedFrameHex,
    );
    assert.deepEqual(peers, [buyerId]);
  },
);
