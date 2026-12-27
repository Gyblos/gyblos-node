import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  answered,
  prepared,
  READ_MS,
  STOP_OPTIONS,
  stream,
} from '../support/cli-e2e-stop';

void test(
  'a paid question asked after the buyer and then the seller died during an answer is answered',
  STOP_OPTIONS,
  async () => {
    const { host, engine, seller, buyer } = await prepared();
    try {
      await buyer.start();
      answered(await buyer.ask('before'));
      const sent = host.chain.sent().length;
      engine.stall(true);
      await stream(buyer, 'cut', AbortSignal.timeout(READ_MS));
      await buyer.current().stop('SIGKILL');
      await seller.current().stop('SIGKILL');
      engine.stall(false);
      await seller.start();
      await buyer.start();
      answered(await buyer.ask('after'));
      assert.equal((await buyer.pool()).length, 1);
      assert.equal(host.chain.sent().length, sent);
    } finally {
      await host.close();
    }
  },
);
