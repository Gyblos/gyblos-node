import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { executionWindow } from '../support/channel-concurrency';
import { channelControl, CONCURRENT_ALPN } from '../support/channel-control';
import { endpoint, within } from '../support/native-fixture';
import { localEngine } from './channel-engines';
import { validatorChannel } from './channel-validator';

void test('local validator: two independent engines share one synthetic channel over Iroh', async (t) => {
  const protocol = CONCURRENT_ALPN;
  const peer = await endpoint(undefined, [protocol]);
  t.after(() => peer.close());
  const caller = await endpoint(undefined, [protocol]);
  t.after(() => caller.close());
  const f = await validatorChannel(
    t,
    caller.id().toString(),
    peer.id().toString(),
  );
  const engines = await Promise.all([
    localEngine(t, true),
    localEngine(t, false),
  ]);
  const [client, server] = await within(
    Promise.all([
      caller.connect(peer.addr(), [...Buffer.from(protocol)]),
      (async () => {
        const incoming = await peer.acceptNext();
        assert.ok(incoming);
        return (await incoming.accept()).connect();
      })(),
    ]),
  );
  assert.equal(client.remoteId().toString(), f.terms.sellerNodeId);
  assert.equal(server.remoteId().toString(), f.terms.buyerNodeId);
  const control = await channelControl(
    client,
    server,
    f.seller(),
    f.terms,
    8,
    2,
    () => f.buyer.snapshot().reservedAtomic,
  );
  assert.equal(control.slots, 2);
  const work = executionWindow(f, control.slots, 1, control.accept);
  t.after(() => work.close());
  const stopped = 'ab'.repeat(16);
  assert.ok(
    work.admit({
      requestId: stopped,
      requestDigest: 'ab'.repeat(32),
      maxAtomic: '200000',
    }),
  );
  await work.reserve(stopped);
  let total = 0n;
  for (const round of [0, 1]) {
    const jobs = [];
    for (const [index, engine] of engines.entries()) {
      const id = (round * 2 + index + 1).toString(16).padStart(32, '0');
      const prompt = 'List four colors in alphabetical order. ' + index;
      const payload = Buffer.from(id + prompt);
      const digest = createHash('sha256').update(payload).digest('hex');
      assert.ok(
        work.admit({
          requestId: id,
          requestDigest: digest,
          maxAtomic: '200000',
        }),
      );
      await work.reserve(id);
      if (round === 0 && index === 0) {
        assert.equal(f.seller().snapshot().reservedAtomic, '400000');
        await work.cancelBeforeDispatch(stopped);
        assert.equal(f.buyer.snapshot().reservedAtomic, '200000');
        assert.equal(f.seller().snapshot().reservedAtomic, '200000');
      }
      const outgoing = await within(client.openBi());
      await outgoing.send.writeAll([...payload]);
      await outgoing.send.finish();
      const incoming = await within(server.acceptBi());
      const received = Buffer.from(await within(incoming.recv.readToEnd(1024)));
      assert.equal(createHash('sha256').update(received).digest('hex'), digest);
      jobs.push(async () => {
        const chunks: Buffer[] = [];
        const stop = new AbortController();
        const interrupt = round === 1 && index === 0;
        const pending = engine.generate({
          prompt: received.subarray(32).toString(),
          maxTokens: 32,
          signal: AbortSignal.any([stop.signal, AbortSignal.timeout(60000)]),
          onText: async (text) => {
            const fragment = Buffer.from(text);
            chunks.push(fragment);
            await incoming.send.writeAll([...fragment]);
            if (interrupt && fragment.length > 0) stop.abort();
          },
        });
        const response = interrupt
          ? await assert.rejects(pending)
          : await pending;
        if (interrupt) assert.ok(stop.signal.aborted);
        await incoming.send.finish();
        const delivered = Buffer.from(
          await within(outgoing.recv.readToEnd(65536)),
        );
        assert.ok(delivered.length > 0);
        assert.ok(delivered.equals(Buffer.concat(chunks)));
        if (response) assert.equal(delivered.toString(), response.text);
        const charge = BigInt(delivered.length) * 100n;
        await work.complete(id, charge);
        t.diagnostic(
          'engine ' +
            index +
            ' tokens ' +
            (response ? response.usage.outputTokens : 'cancelled') +
            ' delivered bytes ' +
            delivered.length,
        );
        return charge;
      });
    }
    assert.equal(work.active(), 2);
    assert.equal(f.buyer.snapshot().reservedAtomic, '400000');
    assert.equal(f.seller().snapshot().reservedAtomic, '400000');
    const costs = await Promise.all(jobs.map((job) => job()));
    total += costs.reduce((sum, cost) => sum + cost, 0n);
    assert.equal(work.active(), 0);
    assert.equal(work.available(), 1000000n - total);
  }
  const settlement = await control.close();
  assert.equal(settlement.chargedAtomic, String(total));
  assert.equal(settlement.refundedAtomic, String(1000000n - total));
  t.diagnostic(
    'settled ' +
      settlement.chargedAtomic +
      ' returned ' +
      settlement.refundedAtomic,
  );
});
