import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { test } from 'node:test';

import { main as chatMain } from '@gyblos/node-app/buyer-chat-cli';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';

import { routingQueueFixture } from './support/buyer-routing-queue';

for (const reroute of [false, true])
  void test(`a question a busy seller keeps refusing tells its caller at each refusal that it waits (other sellers allowed: ${reroute})`, async (t) => {
    const nobody = new Error('no other seller');
    const host = await routingQueueFixture(
      10_000,
      undefined,
      undefined,
      reroute ? (error) => error === nobody : undefined,
    );
    t.after(host.close);
    let attempts = 0;
    const told: [number, boolean][] = [];
    const answered = await host.router.execute(
      {
        ...host.ports,
        select: async (excluded) => {
          const quote = await host.source.offers[0]!.quote(attempts + 1);
          const { nodeId } = quote.offer;
          if (excluded.has(nodeId)) throw nobody;
          return { nodeId, quote };
        },
        sellerBusy: (busy) => told.push([attempts, busy]),
        paid: async (winner) => {
          if (++attempts < 3)
            throw new UnsentSellerBusyError(winner.nodeId, true);
          return 'answered';
        },
      },
      AbortSignal.timeout(10_000),
    );
    assert.equal(answered.result, 'answered');
    assert.equal(attempts, 3);
    assert.deepEqual(told, [
      [1, true],
      [2, true],
    ]);
  });

void test('a question answered at its first attempt says nothing about a busy seller', async (t) => {
  const host = await routingQueueFixture();
  t.after(host.close);
  let told = 0;
  await host.router.execute(
    { ...host.ports, sellerBusy: () => told++, paid: async () => 'answered' },
    AbortSignal.timeout(3_000),
  );
  assert.equal(told, 0);
});

void test('buyer chat prints on the progress stream that the seller is busy', async () => {
  const progress: string[] = [];
  const exitCode = process.exitCode;
  let busy: (() => void) | undefined;
  try {
    await chatMain(
      {
        input: Readable.from([]),
        output: new Writable({
          write(_chunk, _encoding, done) {
            done();
          },
        }),
        progress: (text) => progress.push(text),
        start: async (options: { port: number; onSellerBusy?: () => void }) => {
          busy = options.onSellerBusy;
          throw new Error('stop after capture');
        },
      },
      [],
    );
  } finally {
    process.exitCode = exitCode;
  }
  busy?.();
  assert.equal(progress.join(''), 'The seller is busy with other requests.\n');
});
