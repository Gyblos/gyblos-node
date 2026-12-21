import assert from 'node:assert/strict';
import test from 'node:test';

import type { Connection, Endpoint, EndpointAddr } from '@number0/iroh';

import { createControlTransport } from '@gyblos/transport-iroh/control-client';

function pendingDial() {
  let resolve = (_connection: Connection) => {};
  const dialed = new Promise<Connection>((done) => {
    resolve = done;
  });
  let closes = 0;
  const endpoint = {
    id: () => ({ toString: () => 'local' }),
    connect: () => dialed,
  } as unknown as Endpoint;
  const connection = {
    close: () => {
      closes++;
    },
    closeReason: () => null,
  } as unknown as Connection;
  return {
    endpoint,
    finish: () => resolve(connection),
    closes: () => closes,
  };
}

void test('a control transport reports no idle time while a dial is still running', async () => {
  const dial = pendingDial();
  const transport = createControlTransport(
    dial.endpoint,
    {} as unknown as EndpointAddr,
    'remote',
    { queryMs: 20 },
  );
  assert.equal(typeof transport.idleSince(), 'number');
  await assert.rejects(transport.exchange({ kind: 'catalog' }));
  assert.equal(transport.idleSince(), null);
  dial.finish();
  await transport.settled();
  assert.equal(dial.closes(), 1);
  assert.equal(typeof transport.idleSince(), 'number');
  await transport.close();
  assert.equal(transport.idleSince(), null);
});
