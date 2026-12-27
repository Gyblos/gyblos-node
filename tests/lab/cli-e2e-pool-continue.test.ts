import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { cliE2eSendGate } from '../support/cli-e2e-clock';
import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { observeRenewedCatalog } from '../support/cli-e2e-discovery';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import {
  CASE_MS,
  channelOf,
  CHARGE,
  exhaust,
  RENEWAL_BUDGET,
  SMALL_DEPOSIT,
  smallChannels,
} from '../support/cli-e2e-small-channels';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const CATALOG_MS = '25000';

void test(
  'continue mode replaces an exhausted channel in its own slot while another seller keeps its open channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CASE_MS },
  async () => {
    const host = await cliE2eHost();
    try {
      const first = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
      const second = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const buyer = await host.buyer(
        [first, second],
        smallChannels({ renewalBudgetAtomic: RENEWAL_BUDGET }),
      );
      await exhaust(buyer, first);
      assert.equal((await buyer.current().stop()).code, 0);
      await buyer.start(['--seller', second.role.nodeId]);
      const opened = await buyer.ask('synthetic question for the second');
      assert.equal(opened.payment?.depositAtomic, String(SMALL_DEPOSIT));
      assert.equal(opened.payment?.cumulativeAtomic, String(CHARGE));
      assert.equal((await buyer.current().stop()).code, 0);
      const old = await channelOf(buyer, first);
      const kept = await channelOf(buyer, second);

      assert.equal((await first.current().stop()).code, 0);
      first.env[CLI_E2E_ENV.catalogMs] = CATALOG_MS;
      await first.start();
      await cliE2eListed(host, first);
      const sent = host.chain.sent().length;

      buyer.env[CLI_E2E_ENV.selectionRefreshMs] = String(CLI_E2E.hostMs);
      await buyer.start(['--seller', first.role.nodeId]);
      const gate = cliE2eSendGate();
      host.chain.beforeSend(gate.hook);
      const renewing = buyer.ask('synthetic question after exhaustion');
      await Promise.race([
        gate.arrived,
        renewing.then((reply) => assert.fail(JSON.stringify(reply))),
      ]);
      await observeRenewedCatalog(host, buyer, first);
      gate.release();
      const renewed = await renewing;
      assert.equal(renewed.execution, 'paid', JSON.stringify(renewed));
      assert.equal(renewed.payment?.cumulativeAtomic, String(CHARGE));
      assert.deepEqual(renewed.payment?.continuation, {
        depositAtomic: String(SMALL_DEPOSIT),
        sellerNodeId: first.role.nodeId,
      });
      assert.equal(host.chain.sent().length, sent + 2);
      assert.equal((await buyer.current().stop()).code, 0);
      const pool = await buyer.pool();
      assert.equal(pool.length, 2);
      const replaced = await channelOf(buyer, first);
      assert.notEqual(replaced.channelId, old.channelId);
      assert.equal(replaced.state, 'open');
      assert.deepEqual(await channelOf(buyer, second), kept);

      await buyer.start(['--seller', second.role.nodeId]);
      const reused = await buyer.ask('synthetic question for the second');
      assert.equal(reused.payment?.cumulativeAtomic, String(2n * CHARGE));
      assert.equal(reused.payment?.continuation, undefined);
      assert.equal(host.chain.sent().length, sent + 2);
      assert.equal((await channelOf(buyer, second)).channelId, kept.channelId);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a question that cannot wait for the close of its spent channel says that it was not sent, and the next one is answered',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CASE_MS },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const buyer = await host.buyer(
        [seller],
        smallChannels({ renewalBudgetAtomic: RENEWAL_BUDGET }),
      );
      await exhaust(buyer, seller);
      const generations = seller.generations();
      const sent = host.chain.sent().length;
      const gate = cliE2eSendGate();
      host.chain.beforeSend(gate.hook);
      const refused = await buyer.ask('synthetic question after exhaustion');
      assert.deepEqual(refused, {
        status: 504,
        error: PAID_EXECUTION_CODES.TIMEOUT,
        neverSent: true,
      });
      assert.equal(seller.generations(), generations);
      assert.equal(host.chain.sent().length, sent);
      gate.release();
      const next = await buyer.ask('synthetic question after the close');
      assert.equal(next.execution, 'paid', JSON.stringify(next));
      assert.equal(next.payment?.cumulativeAtomic, String(CHARGE));
      assert.equal(seller.generations(), generations + 1);
      assert.equal(host.chain.sent().length, sent + 2);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
