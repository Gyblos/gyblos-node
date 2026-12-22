import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { executeBuyerFree } from '@gyblos/buyer/free-execution';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import { BUYER_ROUTING_CODES } from '@gyblos/core/constants';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { batchDeferred } from './support/batch-deferred';
import { routingQueueFixture as fixture } from './support/buyer-routing-queue';
import { freeSellerFixture } from './support/free-seller';
import { refusal, WAIT_MS } from './support/renewal-rig';

void test('a question already sent once reports that failure without waiting for a listing', async () => {
  const { input, quote } = await (await freeSellerFixture()).request();
  const { messages, maxTokens } = input;
  const failure = new FreeClientError(FREE_EXECUTION_CODES.TIMEOUT, true);
  let selections = 0;
  await assert.rejects(
    executeBuyerFree(
      { messages, maxTokens },
      {
        resendAfterSend: true,
        renewal: () => listingRenewal(WAIT_MS),
        select: async (_excluded, _signal, needs) => {
          needs?.renewal?.reading().unlisted();
          if (++selections > 1) throw refusal;
          return { nodeId: quote.offer.nodeId, quote };
        },
        execute: async () => {
          throw failure;
        },
      },
    ),
    failure,
  );
  assert.equal(selections, 2);
});

void test('a listing wait after the queue ends with the queue deadline', async (t) => {
  const host = await fixture(200);
  t.after(host.close);
  const entered = batchDeferred<void>();
  const finish = batchDeferred<void>();
  t.after(() => finish.resolve());
  const first = host.router.execute(
    {
      ...host.ports,
      paid: async () => {
        entered.resolve();
        await finish.promise;
        return 'first';
      },
    },
    AbortSignal.timeout(3000),
  );
  await entered.promise;
  const renewal = listingRenewal(60_000);
  renewal.reading().unlisted();
  const second = host.router.execute(
    {
      ...host.ports,
      select: async () => {
        throw refusal;
      },
      relist: renewal.relist,
    },
    AbortSignal.timeout(3000),
  );
  const refused = assert.rejects(second, {
    code: BUYER_ROUTING_CODES.QUEUE_TIMEOUT,
  });
  await setImmediate();
  finish.resolve();
  await first;
  await refused;
});
