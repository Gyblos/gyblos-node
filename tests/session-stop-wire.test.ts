import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { canonicalJson } from '@gyblos/protocol';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  ControlFrameReader,
  encodeControlFrame,
} from '@gyblos/protocol/control-framing';
import {
  parseSessionStopReply,
  parseSessionStopRequest,
  SESSION_STOP,
  type SessionStopTarget,
} from '@gyblos/protocol/session-stop';
import type { BatchChannelService } from '@gyblos/transport-iroh/batch-server';
import { createSessionStopClient } from '@gyblos/transport-iroh/batch-stop-client';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';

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
    { exchange: () => assert.fail('no paid request'), stop },
  );
  const client = createSessionStopClient(
    buyer,
    seller.addr(),
    seller.id().toString(),
  );
  t.after(async () => {
    client.close();
    await buyer.close();
    await server.close();
  });
  return { buyer, client };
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
