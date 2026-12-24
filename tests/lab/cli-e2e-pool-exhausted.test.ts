import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { cliE2eSendGate } from '../support/cli-e2e-clock';
import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { observeRenewedCatalog } from '../support/cli-e2e-discovery';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const SMALL_DEPOSIT = 10_000n;
const CHARGE = 728n;
const CASE_MS = 2 * CLI_E2E.caseMs;
const SMALL = { deposit: SMALL_DEPOSIT, maxAtomic: 9000n };
const WIDE = { deposit: 2n * SMALL_DEPOSIT, maxAtomic: 5000n };
const RENEWAL_BUDGET = '100000';
const ASK = { whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK } as const;
const CATALOG_MS = '25000';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;
type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;

function smallChannels(
  mode: { renewalBudgetAtomic: string } | typeof ASK,
  channels = SMALL,
) {
  return (config: BuyerSelectionConfig) => {
    config.request.maxAtomic = String(channels.maxAtomic);
    config.request.priceCeilings = {
      inputAtomicPerMtok: '200000000',
      outputAtomicPerMtok: '400000000',
    };
    const { renewalBudgetAtomic, ...session } = config.session!;
    assert.ok(renewalBudgetAtomic);
    config.session = {
      ...session,
      depositAtomic: String(channels.deposit),
      ...mode,
    };
  };
}

async function exhaust(buyer: Buyer, seller: Seller, channels = SMALL) {
  await buyer.start(['--seller', seller.role.nodeId]);
  let cumulative = 0n;
  while (channels.deposit - cumulative >= channels.maxAtomic) {
    const reply = await buyer.ask('synthetic question toward exhaustion');
    assert.equal(reply.execution, 'paid', JSON.stringify(reply));
    assert.equal(reply.payment?.approvedAtomic, String(CHARGE));
    cumulative += CHARGE;
    assert.equal(reply.payment?.cumulativeAtomic, String(cumulative));
  }
}

async function channelOf(buyer: Buyer, seller: Seller) {
  const entry = (await buyer.pool()).find(
    (row) => row.terms.sellerNodeId === seller.role.nodeId,
  );
  assert.ok(entry?.stored?.snapshot);
  return entry.stored.snapshot;
}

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

void test(
  'ask mode refuses a same-seller replacement until the owner stores continue, without blocking another seller',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CASE_MS },
  async () => {
    const host = await cliE2eHost();
    try {
      const first = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
      const second = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const buyer = await host.buyer([first, second], smallChannels(ASK));
      await exhaust(buyer, first);
      const old = await channelOf(buyer, first);
      const sent = host.chain.sent().length;
      const generations = first.generations();
      const refused = await buyer.ask('synthetic question after exhaustion');
      assert.deepEqual(refused, {
        status: 400,
        error: SESSION_CODES.REPLACEMENT_REQUIRED,
        neverSent: true,
      });
      assert.equal(first.generations(), generations);
      assert.equal(host.chain.sent().length, sent);
      assert.equal((await buyer.current().stop()).code, 0);
      assert.deepEqual(await channelOf(buyer, first), old);

      await buyer.start(['--seller', second.role.nodeId]);
      for (const cumulative of [CHARGE, 2n * CHARGE]) {
        const other = await buyer.ask('synthetic question for the second');
        assert.equal(other.execution, 'paid', JSON.stringify(other));
        assert.equal(other.payment?.depositAtomic, String(SMALL_DEPOSIT));
        assert.equal(other.payment?.cumulativeAtomic, String(cumulative));
        assert.equal(other.payment?.continuation, undefined);
      }
      assert.equal(host.chain.sent().length, sent + 1);
      assert.equal((await buyer.current().stop()).code, 0);
      const kept = await channelOf(buyer, second);

      const stored = await buyer.run([
        'buyer',
        'when-exhausted',
        CHANNEL_WHEN_EXHAUSTED.CONTINUE,
        '0.04',
      ]);
      assert.equal(stored.code, 0, stored.stderr);
      await buyer.start(['--seller', first.role.nodeId]);
      const renewed = await buyer.ask('synthetic question after continue');
      assert.equal(renewed.execution, 'paid', JSON.stringify(renewed));
      assert.equal(renewed.payment?.cumulativeAtomic, String(CHARGE));
      assert.deepEqual(renewed.payment?.continuation, {
        depositAtomic: String(SMALL_DEPOSIT),
        sellerNodeId: first.role.nodeId,
      });
      assert.equal(first.generations(), generations + 1);
      assert.equal(host.chain.sent().length, sent + 3);
      const replaced = await channelOf(buyer, first);
      assert.notEqual(replaced.channelId, old.channelId);
      assert.equal(replaced.state, 'open');
      assert.deepEqual(await channelOf(buyer, second), kept);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

for (const mode of [
  CHANNEL_WHEN_EXHAUSTED.ASK,
  CHANNEL_WHEN_EXHAUSTED.STOP,
] as const)
  void test(
    `with ${mode}, unpinned requests use another seller's open channel and never the exhausted one`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CASE_MS },
    async () => {
      const host = await cliE2eHost();
      try {
        const first = await host.seller(
          CLI_E2E_OFFERS.PAID,
          CLI_E2E_PRICES.HIGH,
        );
        const second = await host.seller(
          CLI_E2E_OFFERS.PAID,
          CLI_E2E_PRICES.HIGH,
        );
        const buyer = await host.buyer(
          [first, second],
          smallChannels(
            mode === CHANNEL_WHEN_EXHAUSTED.ASK
              ? ASK
              : { renewalBudgetAtomic: RENEWAL_BUDGET },
            WIDE,
          ),
        );
        await exhaust(buyer, first, WIDE);
        assert.equal((await buyer.current().stop()).code, 0);
        await buyer.start(['--seller', second.role.nodeId]);
        const opened = await buyer.ask('synthetic question for the second');
        assert.equal(opened.payment?.depositAtomic, String(WIDE.deposit));
        assert.equal((await buyer.current().stop()).code, 0);
        if (mode === CHANNEL_WHEN_EXHAUSTED.STOP) {
          const stored = await buyer.run(['buyer', 'when-exhausted', mode]);
          assert.equal(stored.code, 0, stored.stderr);
        }
        const sent = host.chain.sent().length;
        const exhausted = first.generations();
        const served = second.generations();

        await buyer.start();
        let cumulative = CHARGE;
        while (WIDE.deposit - cumulative >= WIDE.maxAtomic) {
          const reply = await buyer.ask('synthetic unpinned question');
          assert.equal(
            reply.execution,
            'paid',
            `after ${cumulative}: ${JSON.stringify(reply)}`,
          );
          cumulative += CHARGE;
          assert.equal(reply.payment?.cumulativeAtomic, String(cumulative));
          assert.equal(reply.payment?.continuation, undefined);
        }
        assert.equal(first.generations(), exhausted);
        assert.equal(
          second.generations(),
          served + Number(cumulative / CHARGE - 1n),
        );
        assert.equal(host.chain.sent().length, sent);
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );

void test(
  'stop mode opens and renews nothing and keeps serving a channel that is still open',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CASE_MS },
  async () => {
    const host = await cliE2eHost();
    try {
      const first = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
      const second = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const third = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
      const buyer = await host.buyer(
        [first, second, third],
        smallChannels({ renewalBudgetAtomic: RENEWAL_BUDGET }),
      );
      await exhaust(buyer, first);
      assert.equal((await buyer.current().stop()).code, 0);
      await buyer.start(['--seller', second.role.nodeId]);
      const opened = await buyer.ask('synthetic question for the second');
      assert.equal(opened.payment?.depositAtomic, String(SMALL_DEPOSIT));
      assert.equal((await buyer.current().stop()).code, 0);
      const stop = await buyer.run([
        'buyer',
        'when-exhausted',
        CHANNEL_WHEN_EXHAUSTED.STOP,
      ]);
      assert.equal(stop.code, 0, stop.stderr);
      const sent = host.chain.sent().length;
      const balance = await buyer.balance();
      const exhausted = await channelOf(buyer, first);

      for (const seller of [first, third]) {
        await buyer.start(['--seller', seller.role.nodeId]);
        const before = seller.generations();
        const refused = await buyer.ask('synthetic question with stop');
        assert.deepEqual(refused, {
          status: 400,
          error: SESSION_CODES.REPLACEMENT_REQUIRED,
          neverSent: true,
        });
        assert.equal(seller.generations(), before);
        assert.equal((await buyer.current().stop()).code, 0);
      }
      assert.deepEqual(await channelOf(buyer, first), exhausted);

      await buyer.start(['--seller', second.role.nodeId]);
      const served = second.generations();
      const reply = await buyer.ask('synthetic pinned question with stop');
      assert.equal(reply.execution, 'paid', JSON.stringify(reply));
      assert.equal(reply.payment?.cumulativeAtomic, String(2n * CHARGE));
      assert.equal(reply.payment?.continuation, undefined);
      assert.equal(second.generations(), served + 1);
      assert.equal(host.chain.sent().length, sent);
      assert.equal(await buyer.balance(), balance);
      assert.equal((await buyer.pool()).length, 2);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
