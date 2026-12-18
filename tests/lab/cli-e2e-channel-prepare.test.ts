import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ONE_USDC = '1000000';

void test(
  'a channel prepared before the first question makes that question open no channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer([seller], (config) => {
        config.request.maxAtomic = ONE_USDC;
        config.session = { ...config.session!, depositAtomic: ONE_USDC };
      });
      await buyer.start(['--seller', seller.role.nodeId, '--prepare']);
      const [prepared] = await cliE2eUntil(
        async () => {
          const rows = await buyer.pool();
          const [row] = rows;
          return row?.stored?.snapshot.state === 'open' &&
            row.requestId === null
            ? rows
            : undefined;
        },
        () => buyer.current().finished()?.stderr,
        'the prepared channel',
      );
      const channelId = prepared?.stored?.snapshot.channelId;
      assert.ok(channelId);
      assert.equal(prepared?.requestId, null);
      const sent = host.chain.sent().length;

      const reply = await buyer.ask('short question one');
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.payment?.continuation, undefined);
      assert.equal(host.chain.sent().length, sent);

      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.stored?.snapshot.channelId, channelId);
      assert.equal(pool[0]!.stored?.snapshot.state, 'open');
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
