import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SHARED_SELLER_CHAINS,
  SHARED_SELLER_OPTIONS,
  sharedSeller,
} from '../support/cli-e2e-shared-seller';

for (const [chain, times] of Object.entries(SHARED_SELLER_CHAINS)) {
  void test(
    `two new buyers that ask one seller at the same moment are both answered, on ${chain}`,
    SHARED_SELLER_OPTIONS,
    async () => {
      const f = await sharedSeller(times);
      try {
        const buyers = [await f.buyer(), await f.buyer()];
        const before = f.host.chain.sent().length;
        f.slow();
        await Promise.all(
          buyers.map((buyer, index) =>
            buyer.question(`first question of buyer ${index}`),
          ),
        );
        for (const [index, buyer] of buyers.entries())
          await buyer.question(`second question of buyer ${index}`);
        assert.equal(f.host.chain.sent().length - before, buyers.length);
        assert.equal(f.seller.generations(), 2 * buyers.length);
        for (const buyer of buyers) await buyer.exact();
      } finally {
        await f.host.close();
      }
    },
  );
}
