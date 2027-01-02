import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  connect,
  constants,
  createServer,
  type Http2Session,
  type ServerHttp2Session,
  type ServerHttp2Stream,
} from 'node:http2';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import {
  ControlFrameReader,
  encodeControlFrame,
} from '@gyblos/protocol/control-framing';
import { httpsStream } from '@gyblos/transport-https/stream';

const bounded = { timeout: 10000 };
const large = Array.from({ length: 512 * 1024 }, (_, index) => index % 256);

async function pair(t: TestContext) {
  const server = createServer();
  const sessions = new Set<Http2Session>();
  const incoming = new Promise<ServerHttp2Session>((resolve) => {
    server.once('session', (session) => {
      sessions.add(session);
      session.once('close', () => sessions.delete(session));
      resolve(session);
    });
  });
  t.after(async () => {
    for (const session of sessions) session.destroy();
    if (server.listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const connection = connect('http://127.0.0.1:' + address.port);
  sessions.add(connection);
  const session = await incoming;
  async function open() {
    const stream = new Promise<ServerHttp2Stream>((resolve) => {
      session.once('stream', (raw) => {
        raw.respond({ ':status': 200 });
        resolve(raw);
      });
    });
    const client = connection.request(
      { ':method': 'POST' },
      { endStream: false },
    );
    const left = httpsStream(client);
    const peer = await stream;
    const right = httpsStream(peer);
    return { left, right, client, peer };
  }
  return { ...(await open()), open };
}

void test(
  'HTTPS duplex carries consecutive canonical frames across fragmented writes and reads',
  bounded,
  async (t) => {
    const { left, right } = await pair(t);
    const request = { requestId: 'r1', chunk: '🗻', count: 123 };
    const next = { requestId: 'r2', chunk: '終' };
    const frame = Array.from(encodeControlFrame(request));
    const second = Array.from(encodeControlFrame(next));
    const prefix = right.recv.readExact(CONTROL_LIMITS.prefixBytes);
    await left.send.writeAll(frame.slice(0, 1));
    await left.send.writeAll(frame.slice(1, 3));
    await left.send.writeAll(frame.slice(3).concat(second));
    const header = await prefix;
    assert.deepEqual(header, frame.slice(0, CONTROL_LIMITS.prefixBytes));
    const reader = new ControlFrameReader();
    reader.push(Uint8Array.from(header));
    reader.push(
      Uint8Array.from(
        await right.recv.readExact(frame.length - CONTROL_LIMITS.prefixBytes),
      ),
    );
    assert.deepEqual(reader.finish(), request);
    assert.deepEqual(await right.recv.readExact(second.length), second);
    await left.send.finish();
    assert.deepEqual(await right.recv.read(1), []);
    assert.deepEqual(await right.recv.read(32), []);
    await right.send.finish();
    assert.deepEqual(await left.recv.readToEnd(0), []);
  },
);

void test(
  'HTTPS duplex reads available bytes without waiting for a full buffer and half-closes separately',
  bounded,
  async (t) => {
    const { left, right } = await pair(t);
    await left.send.writeAll([2, 3]);
    const head = await right.recv.read(20);
    assert.ok(head.length >= 1 && head.length <= 2);
    assert.deepEqual(
      head.concat(await right.recv.readExact(2 - head.length)),
      [2, 3],
    );
    await right.send.writeAll([4, 5, 6]);
    await right.send.finish();
    assert.deepEqual(await left.recv.readToEnd(3), [4, 5, 6]);
    await left.send.writeAll([7, 8]);
    await left.send.finish();
    assert.deepEqual(await right.recv.readToEnd(2), [7, 8]);
    assert.deepEqual(await left.recv.read(1), []);
    await assert.rejects(left.send.writeAll([9]));
  },
);

void test(
  'HTTPS duplex applies backpressure and preserves both directions through a large exchange',
  bounded,
  async (t) => {
    const { left, right } = await pair(t);
    let written = false;
    const uploaded = left.send.writeAll(large).then(() => {
      written = true;
    });
    await setImmediate();
    assert.equal(written, false);
    const download = right.send.writeAll(large);
    const [a, b] = await Promise.all([
      left.recv.readExact(large.length),
      right.recv.readExact(large.length),
      uploaded,
      download,
    ]);
    assert.deepEqual(a, large);
    assert.deepEqual(b, large);
    await Promise.all([left.send.finish(), right.send.finish()]);
    assert.deepEqual(await left.recv.read(1), []);
    assert.deepEqual(await right.recv.read(1), []);
  },
);

void test(
  'HTTPS duplex rejects truncation instead of padding the body',
  bounded,
  async (t) => {
    const { left, right } = await pair(t);
    const truncated = assert.rejects(right.recv.readExact(5));
    await left.send.writeAll([1, 2, 3]);
    await left.send.finish();
    await truncated;
  },
);

void test(
  'HTTPS duplex refuses more than the caller limit even at the final byte',
  bounded,
  async (t) => {
    const { left, right } = await pair(t);
    const overflow = assert.rejects(right.recv.readToEnd(2));
    await left.send.writeAll([1, 2]);
    await left.send.writeAll([3]);
    await overflow;
  },
);

void test(
  'HTTPS duplex rejects concurrent readers and invalid bounds before consuming bytes',
  bounded,
  async (t) => {
    const { left, right } = await pair(t);
    assert.deepEqual(await right.recv.readExact(0), []);
    await assert.rejects(right.recv.read(-1));
    await assert.rejects(right.recv.readExact(1.1));
    await assert.rejects(right.recv.readToEnd(Infinity));
    for (const bytes of [[256], [-1], [1.5], [NaN]])
      await assert.rejects(left.send.writeAll(bytes));
    const first = right.recv.readExact(1);
    await assert.rejects(right.recv.read(1));
    await assert.rejects(right.recv.readToEnd(10));
    await left.send.writeAll([42]);
    assert.deepEqual(await first, [42]);
  },
);

void test(
  'HTTPS duplex maps reset to cancellation and rejects pending reads on both ends',
  bounded,
  async (t) => {
    const { left, right, peer } = await pair(t);
    const received = assert.rejects(right.recv.read(1));
    const waiting = assert.rejects(left.recv.readToEnd(32));
    await left.send.reset(0n);
    await Promise.all([received, waiting]);
    assert.equal(peer.rstCode, constants.NGHTTP2_INTERNAL_ERROR);
    await assert.rejects(right.send.finish());
    await assert.rejects(right.recv.read(1));
    await right.recv.stop(0n);
  },
);

void test(
  'HTTPS duplex stop cancels blocked writes and a subsequent finish never succeeds',
  bounded,
  async (t) => {
    const { left, right, client } = await pair(t);
    const written = assert.rejects(left.send.writeAll(large));
    await setImmediate();
    await right.recv.stop(1n);
    await written;
    assert.equal(client.rstCode, constants.NGHTTP2_INTERNAL_ERROR);
    await assert.rejects(left.send.finish());
    await assert.rejects(left.recv.readToEnd(32));
  },
);

void test(
  'HTTPS duplex rejects a remote reset following a partial message despite a completed upload',
  bounded,
  async (t) => {
    const { left, right } = await pair(t);
    await left.send.finish();
    assert.deepEqual(await right.recv.read(1), []);
    await right.send.writeAll([1]);
    assert.deepEqual(await left.recv.readExact(1), [1]);
    const pending = assert.rejects(left.recv.read(1));
    await right.send.reset(0n);
    await pending;
  },
);

void test(
  'HTTPS duplex consumes stream errors privately even without a pending reader',
  bounded,
  async (t) => {
    const { client, left } = await pair(t);
    client.destroy(Error('hidden-canary'));
    await setImmediate();
    const safe = (error: unknown) =>
      error instanceof Error && !error.message.includes('hidden-canary');
    await assert.rejects(left.recv.read(1), safe);
    await assert.rejects(left.send.writeAll([1]), safe);
    await left.send.reset(7n);
  },
);

void test(
  'HTTPS duplex detects a native client reset before a response',
  bounded,
  async (t) => {
    const { client, right } = await pair(t);
    const pending = assert.rejects(right.recv.readToEnd(1));
    client.destroy(new Error('synthetic-client-failure'));
    await pending;
    await assert.rejects(right.send.writeAll([1]));
  },
);

void test(
  'HTTPS duplex rejects overlapping writers and finish while a write is still blocked',
  bounded,
  async (t) => {
    const { left, right } = await pair(t);
    const sending = left.send.writeAll(large);
    await assert.rejects(left.send.writeAll([1]));
    await assert.rejects(left.send.finish());
    assert.deepEqual(await right.recv.readExact(large.length), large);
    await sending;
    await left.send.finish();
    assert.deepEqual(await right.recv.read(1), []);
  },
);

void test(
  'HTTPS duplex never gives two readers ownership of one underlying stream',
  bounded,
  async (t) => {
    const { left, right, peer } = await pair(t);
    const again = httpsStream(peer);
    const first = right.recv.readExact(1);
    const second = assert.rejects(again.recv.read(1));
    await left.send.writeAll([1, 2]);
    await second;
    assert.deepEqual(await first, [1]);
    assert.deepEqual(await again.recv.read(1), [2]);
  },
);

void test(
  'HTTPS duplex rejects a session transport failure with reads in flight',
  bounded,
  async (t) => {
    const { left, right, peer, client } = await pair(t);
    await left.send.finish();
    assert.deepEqual(await right.recv.read(1), []);
    const pending = assert.rejects(left.recv.readToEnd(32));
    const session = peer.session;
    assert.ok(session);
    assert.ok(client.session);
    const localError = once(session, 'error');
    const remoteError = once(client.session, 'error');
    session.destroy(Error('synthetic-session-failure'));
    await Promise.all([pending, localError, remoteError]);
  },
);

void test(
  'HTTPS duplex retains buffered replies until a delayed reader consumes them after both finishes',
  bounded,
  async (t) => {
    const { left, right } = await pair(t);
    await left.send.finish();
    assert.deepEqual(await right.recv.read(1), []);
    await right.send.writeAll([1, 0, 255, 2]);
    await right.send.finish();
    await setImmediate();
    await setImmediate();
    assert.deepEqual(await left.recv.readToEnd(4), [1, 0, 255, 2]);
    assert.deepEqual(await left.recv.read(1), []);
  },
);

void test(
  'HTTPS duplex rejects reads and writes after a native CANCEL arrives',
  bounded,
  async (t) => {
    const { client, right, peer } = await pair(t);
    const aborted = once(peer, 'aborted');
    client.close(constants.NGHTTP2_CANCEL);
    await aborted;
    assert.equal(peer.rstCode, constants.NGHTTP2_CANCEL);
    await assert.rejects(right.recv.readToEnd(1));
    await assert.rejects(right.send.writeAll([1]));
  },
);

void test(
  'HTTPS duplex cancellation only interrupts its own stream on a shared session',
  bounded,
  async (t) => {
    const { left, right, open } = await pair(t);
    const other = await open();
    const interrupted = assert.rejects(left.recv.readToEnd(10));
    await other.left.send.writeAll([7]);
    await right.recv.stop(0n);
    await interrupted;
    await other.left.send.finish();
    assert.deepEqual(await other.right.recv.readToEnd(1), [7]);
    await other.right.send.writeAll([9]);
    await other.right.send.finish();
    assert.deepEqual(await other.left.recv.readToEnd(1), [9]);
  },
);
