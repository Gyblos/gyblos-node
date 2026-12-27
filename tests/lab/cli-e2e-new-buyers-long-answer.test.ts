import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SHARED_SELLER_CHAINS,
  SHARED_SELLER_OPTIONS,
  sharedSeller,
} from '../support/cli-e2e-shared-seller';
import { cliE2eUntil } from '../support/cli-e2e-wait';

const LONGER_THAN_OPENING_MS = 30_000;

for (const [chain, times] of Object.entries(SHARED_SELLER_CHAINS)) {
  void test(
    `a new buyer is answered when the seller starts a long answer for another buyer while it is about to send its deposit, on ${chain}`,
    SHARED_SELLER_OPTIONS,
    async () => {
      const f = await sharedSeller(times);
      try {
        const [known, late] = [await f.buyer(), await f.buyer()];
        await known.question('first question of the known buyer');
        const before = f.host.chain.sent().length;
        f.slow();
        const asking = late.question('first question of the new buyer');
        await cliE2eUntil(
          async () => (await late.pool()).length > 0 || undefined,
          () => undefined,
          'the new buyer is opening its channel',
        );
        const { answering } = await f.longAnswer(() =>
          known.question('long question of the known buyer'),
        );
        await Promise.all([answering, asking]);
        await late.question('second question of the new buyer');
        assert.equal(f.host.chain.sent().length - before, 1);
        assert.equal(f.seller.generations(), 4);
        await known.exact();
        await late.exact();
      } finally {
        await f.host.close();
      }
    },
  );
}

void test(
  'a new buyer whose deposit lands during a longer answer for another buyer waits for its turn and is answered, on a slow chain',
  SHARED_SELLER_OPTIONS,
  async () => {
    const f = await sharedSeller(SHARED_SELLER_CHAINS['a slow chain']);
    try {
      const [known, late] = [await f.buyer(), await f.buyer()];
      await known.question('first question of the known buyer');
      const before = f.host.chain.sent().length;
      f.slow();
      let answered = false;
      const asking = late
        .question('first question of the new buyer')
        .then(() => (answered = true));
      await cliE2eUntil(
        async () => f.host.chain.sent().length > before || undefined,
        () => undefined,
        'the deposit of the new buyer is sent',
      );
      const { answering } = await f.longAnswer(
        () => known.question('long question of the known buyer'),
        LONGER_THAN_OPENING_MS,
      );
      await answering;
      assert.equal(answered, false);
      await asking;
      await late.question('second question of the new buyer');
      assert.equal(f.host.chain.sent().length - before, 1);
      assert.equal(f.seller.generations(), 4);
      await known.exact();
      await late.exact();
    } finally {
      await f.host.close();
    }
  },
);
