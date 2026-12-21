import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { paidReply } from '../support/cli-e2e-seller-failures';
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

void test(
  'after the seller idle-closes a prepared channel the next question opens one new channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost({
      [CLI_E2E_ENV.expiredCheckMs]: '500',
      [CLI_E2E_ENV.batchPollMs]: '500',
      [CLI_E2E_ENV.readinessTickMs]: '30000',
    });
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      await buyer.start(['--seller', seller.role.nodeId, '--prepare']);
      const prepared = await cliE2eUntil(
        async () => {
          const [entry] = await buyer.pool();
          return entry?.stored?.snapshot.state === 'open' &&
            entry.requestId === null
            ? entry.stored.snapshot.channelId
            : undefined;
        },
        () => buyer.current().finished()?.stderr,
        'the prepared channel',
      );
      await host.advance(BATCH_SESSION_DEFAULTS.unusedIdleMs + 1000);
      await cliE2eUntil(
        async () => {
          const [entry] = await buyer.pool();
          return entry?.stored?.snapshot.state === 'closed' &&
            entry.refundedAtomic === ONE_USDC
            ? true
            : undefined;
        },
        () =>
          buyer.current().finished()?.stderr ??
          seller.current().finished()?.stderr,
        'the idle close and full refund before expiry',
      );
      assert.equal(await buyer.balance(), funded);
      await cliE2eListed(host, seller);
      const sent = host.chain.sent().length;
      const reply = await buyer.ask('short question after the idle close');
      assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
      const [next] = await buyer.pool();
      assert.ok(next?.stored);
      assert.notEqual(next.stored.snapshot.channelId, prepared);
      assert.equal(next.stored.snapshot.state, 'open');
      assert.equal(next.uncertain, false);
      assert.equal(host.chain.sent().length, sent + 1);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
