import assert from 'node:assert/strict';
import { test } from 'node:test';

import { routingQueueFixture } from './support/buyer-routing-queue';

void test('a paid attempt its caller gave up releases the seller owner for the next request', async (t) => {
  const host = await routingQueueFixture(3000);
  t.after(host.close);
  const gaveUp = await host.router
    .execute(
      {
        ...host.ports,
        paid: (_winner, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), {
              once: true,
            });
          }),
      },
      AbortSignal.timeout(300),
    )
    .then(
      () => 'answered',
      () => 'gave up',
    );
  assert.equal(gaveUp, 'gave up');
  assert.equal(host.router.activeRequests(), 0);
  await assert.doesNotReject(
    host.router.execute(
      {
        ...host.ports,
        paid: async () => 'answer',
      },
      AbortSignal.timeout(3000),
    ),
  );
});
