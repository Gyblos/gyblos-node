import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { UnsentSellerBusyError } from '@gyblos/node/buyer-paid-error';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';

import { multisellerLoopback } from './support/multiseller-session';

async function connected(t: TestContext) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const [offer] = f.offers;
  assert.ok(offer);
  const wire = { lost: false, live: 0 };
  const { endpoint } = f.options;
  const buyer = createBuyerSessionPool({
    ...f.options,
    openingSupportsBlocks: false,
    endpoint: {
      ...endpoint,
      connect: async (...args) => {
        if (wire.lost) throw new Error('synthetic lost connection');
        const connection = await endpoint.connect(...args);
        wire.live++;
        void connection.closed().then(() => wire.live--);
        return connection;
      },
    },
  });
  t.after(buyer.close);
  const ask = async (sequence: number, signal = t.signal) =>
    buyer.execute(await offer.quote(sequence), offer.input, signal);
  return { f, offer, wire, buyer, ask };
}
async function openChannel(t: TestContext) {
  const rig = await connected(t);
  await rig.ask(1);
  assert.equal(rig.wire.live, 1);
  return rig;
}
const waits = (error: unknown) => {
  assert.ok(error instanceof UnsentSellerBusyError, String(error));
  return error.waitable;
};

void test('a buyer that will wait for its turn keeps no connection to the busy seller', async (t) => {
  const { f, offer, wire, ask } = await openChannel(t);
  offer.busy(true);
  await assert.rejects(ask(2), waits);
  assert.equal(wire.live, 0);
  offer.busy(false);
  await ask(3);
  assert.equal(wire.live, 1);
  assert.deepEqual(f.a.calls, ['deposit']);
});

void test('a question on an open channel that never reached the seller waits its turn, and nothing is left in doubt', async (t) => {
  const { f, offer, wire, ask } = await openChannel(t);
  offer.busy(true);
  await assert.rejects(ask(2), waits);
  offer.busy(false);
  wire.lost = true;
  await assert.rejects(ask(3), waits);
  await assert.rejects(ask(4), waits);
  wire.lost = false;
  await ask(5);
  assert.deepEqual(f.a.calls, ['deposit']);
});

void test('a buyer that waits after opening its channel lets go of its connection, and uses that same channel later', async (t) => {
  const { f, offer, wire, buyer, ask } = await connected(t);
  const { sellerNodeId } = f.a.terms;
  buyer.releaseConnection(sellerNodeId);
  await buyer.prepare(await offer.quote(1), t.signal);
  assert.equal(wire.live, 1);
  buyer.releaseConnection(sellerNodeId);
  await setImmediate();
  assert.equal(wire.live, 0);
  await ask(2);
  assert.equal(wire.live, 1);
  assert.deepEqual(f.a.calls, ['deposit']);
});

void test('letting go of a connection never cuts a question that is being answered', async (t) => {
  const { f, offer, wire, buyer, ask } = await openChannel(t);
  let released = 0;
  const { generate } = offer.live.engine;
  offer.live.engine.generate = async (input) => {
    buyer.releaseConnection(f.a.terms.sellerNodeId);
    released++;
    return generate(input);
  };
  await ask(2);
  assert.equal(released, 1);
  assert.equal(wire.live, 1);
});
