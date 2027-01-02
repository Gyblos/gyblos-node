import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import type { TestContext } from 'node:test';

import { batchDeferred } from '../support/batch-deferred';

export async function pausableEngine(t: TestContext, base: string) {
  const upstream = new URL(base);
  assert.equal(upstream.hostname, '127.0.0.1');
  const paused = batchDeferred<void>();
  let hold = false;
  const server = createServer((incoming, outgoing) => {
    const wait =
      hold &&
      incoming.method === 'POST' &&
      incoming.url === upstream.pathname + '/chat/completions';
    if (wait) hold = false;
    const forward = request(
      {
        host: upstream.hostname,
        port: upstream.port,
        path: incoming.url,
        method: incoming.method,
        headers: { 'content-type': 'application/json' },
      },
      (response) => {
        response.once('error', () => outgoing.destroy());
        if (wait && response.statusCode === 200) {
          response.once('readable', () => paused.resolve());
          return;
        }
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      },
    );
    outgoing.once('close', () => forward.destroy());
    forward.once('error', () => outgoing.destroy());
    incoming.pipe(forward);
  });
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    base: 'http://127.0.0.1:' + address.port + upstream.pathname,
    pauseNext() {
      hold = true;
      return paused.promise;
    },
  };
}
