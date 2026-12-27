import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import test from 'node:test';

import { LOCALHOST } from '@gyblos/config';

import { socketStream } from './support/control-loopback';

void test('a connection reset before a read fails that read instead of ending the stream', async (t) => {
  const server = createServer((socket) => socket.resetAndDestroy());
  t.after(() => server.close());
  server.listen(0, LOCALHOST);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const socket = connect({ host: LOCALHOST, port: address.port });
  const stream = socketStream(socket);
  await new Promise((resolve) => socket.once('close', resolve));
  await assert.rejects(stream.recv.read(1), { code: 'ECONNRESET' });
});
