import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import {
  CLI_E2E_SLOW_PACE,
  cliE2eAllLanded,
  fastChain,
  slowChain,
} from '../support/cli-e2e-chain-pace';
import { cliE2eSendGate } from '../support/cli-e2e-clock';
import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const LEGACY = process.env[CLI_E2E_ENV.legacyRoot];
const SKIP =
  NATIVE_CAPABILITY.transportSkip ||
  (LEGACY
    ? false
    : `${CLI_E2E_ENV.legacyRoot} names no develop-era checkout with the CLI E2E harness`);
const OPTIONS = { skip: SKIP, timeout: CLI_E2E.caseMs };
const DEPOSIT = 1_000_000n;
const SMALL_DEPOSIT = 10_000n;
const CHARGE = 728n;
const STALE_CONNECTION_MS = 90_000;
const RETRY_MS = 5_000;
const afterLegacy = ({ chain }: CliE2eHost) => {
  if (CLI_E2E.slowChain) slowChain(chain);
};
type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;
type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

function legacyJournal(buyer: Buyer) {
  return inspectBatchSession(
    batchSessionPathsIn(buyer.home.environment, 'buyer'),
  );
}

async function served(buyer: Buyer, content: string) {
  const deadline = Date.now() + STALE_CONNECTION_MS;
  for (;;) {
    const reply = await buyer.ask(content);
    if (reply.error !== PAID_EXECUTION_CODES.INTERNAL || Date.now() > deadline)
      return reply;
    await delay(RETRY_MS);
  }
}

async function row(buyer: Buyer, seller: Seller) {
  return (await buyer.pool()).find(
    (entry) => entry.terms.sellerNodeId === seller.role.nodeId,
  );
}

async function legacyOpen(host: CliE2eHost, sellers: number) {
  const all: Seller[] = [];
  for (let index = 0; index < sellers; index++) all.push(await host.seller());
  const buyer = await host.buyer(all);
  const funded = await buyer.balance();
  await buyer.start(['--seller', all[0]!.role.nodeId], LEGACY);
  const opened = await buyer.ask('synthetic question on the legacy buyer');
  assert.equal(opened.execution, 'paid');
  assert.equal(opened.payment?.cumulativeAtomic, '8');
  assert.equal((await buyer.current().stop()).code, 0);
  const journal = await legacyJournal(buyer);
  assert.equal(journal?.snapshot.state, 'open');
  return { sellers: all, buyer, funded, journal: journal! };
}

void test(
  'an open single-slot channel is adopted in place and keeps serving its seller',
  OPTIONS,
  async () => {
    const host = await cliE2eHost({}, LEGACY);
    try {
      const { sellers, buyer, funded, journal } = await legacyOpen(host, 1);
      const sent = host.chain.sent().length;
      await buyer.start();
      const reply = await buyer.ask('synthetic question after migration');
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.payment?.cumulativeAtomic, '16');
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.legacy, true);
      assert.equal(pool[0]!.terms.sellerNodeId, sellers[0]!.role.nodeId);
      assert.equal(
        pool[0]!.stored?.snapshot.channelId,
        journal.snapshot.channelId,
      );
      await cliE2eAllLanded();
      assert.equal(host.chain.sent().length, sent);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a renewed single-slot channel is adopted with its earlier generation charged once',
  OPTIONS,
  async () => {
    const host = await cliE2eHost({}, LEGACY);
    fastChain(host.chain);
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const buyer = await host.buyer([seller], (config) => {
        config.request.maxAtomic = '9000';
        config.request.priceCeilings = {
          inputAtomicPerMtok: '200000000',
          outputAtomicPerMtok: '400000000',
        };
        config.session = {
          ...config.session!,
          depositAtomic: String(SMALL_DEPOSIT),
          renewalBudgetAtomic: '30000',
        };
      });
      const funded = await buyer.balance();
      await buyer.start([], LEGACY);
      for (let index = 0; index < 3; index++)
        assert.equal(
          (await buyer.ask('synthetic legacy question')).execution,
          'paid',
        );
      assert.equal((await buyer.current().stop()).code, 0);
      const renewed = await legacyJournal(buyer);
      assert.equal(renewed?.snapshot.cumulativeAtomic, String(CHARGE));
      const sent = host.chain.sent().length;
      afterLegacy(host);

      await buyer.start();
      const reply = await buyer.ask('synthetic question after migration');
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.payment?.cumulativeAtomic, String(2n * CHARGE));
      assert.equal(reply.payment?.continuation, undefined);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.legacy, true);
      assert.equal(
        pool[0]!.stored?.snapshot.channelId,
        renewed?.snapshot.channelId,
      );
      await cliE2eAllLanded();
      assert.equal(host.chain.sent().length, sent);
      assert.equal(await buyer.balance(), funded - 2n * CHARGE - SMALL_DEPOSIT);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a single-slot channel closed by /settle is adopted with its refund, and the next question opens another in the same file',
  OPTIONS,
  async () => {
    const host = await cliE2eHost({}, LEGACY);
    fastChain(host.chain);
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      const chat = await buyer.run(
        ['buyer', 'chat'],
        ['synthetic chat question', '/settle', '/exit'],
        LEGACY,
      );
      assert.equal(chat.code, 0, chat.stderr);
      assert.equal((await legacyJournal(buyer))?.snapshot.state, 'closed');
      assert.equal(await buyer.balance(), funded - 8n);
      const sent = host.chain.sent().length;
      afterLegacy(host);

      await buyer.start();
      const [closed] = await buyer.pool();
      assert.equal(closed?.legacy, true);
      assert.equal(closed?.stored?.snapshot.state, 'closed');
      assert.equal(closed?.uncertain, false);
      assert.equal(closed?.refundedAtomic, String(DEPOSIT - 8n));
      const reply = await buyer.ask('synthetic question after settle');
      assert.equal(reply.execution, 'paid', JSON.stringify(reply));
      assert.equal(reply.payment?.cumulativeAtomic, '8');
      const [opened, ...others] = await buyer.pool();
      assert.equal(others.length, 0);
      assert.equal(opened?.legacy, true);
      assert.equal(opened.priorSpentAtomic, '8');
      assert.equal(opened.stored?.snapshot.state, 'open');
      assert.notEqual(
        opened.stored.snapshot.channelId,
        closed?.stored?.snapshot.channelId,
      );
      assert.equal(host.chain.sent().length, sent + 1);
      assert.equal(await buyer.balance(), funded - 8n - DEPOSIT);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a single-slot opening interrupted by a crash is adopted uncertain, blocks, and withdraw returns its one deposit',
  OPTIONS,
  async () => {
    const host = await cliE2eHost({}, LEGACY);
    fastChain(host.chain);
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      await buyer.start([], LEGACY);
      const gate = cliE2eSendGate();
      host.chain.beforeSend(gate.hook);
      const asking = buyer
        .ask('synthetic question during opening')
        .catch(() => undefined);
      await Promise.race([
        gate.arrived,
        asking.then(() => assert.fail('Legacy request ended before opening')),
      ]);
      assert.equal((await buyer.current().stop('SIGKILL')).signal, 'SIGKILL');
      assert.equal(await asking, undefined);
      gate.release();
      const pending = await legacyJournal(buyer);
      assert.ok(pending?.openingPending);
      afterLegacy(host);

      await buyer.start();
      const [adopted] = await buyer.pool();
      assert.equal(adopted?.legacy, true);
      assert.equal(adopted?.uncertain, true);
      const generations = seller.generations();
      assert.deepEqual(await buyer.ask('synthetic question after migration'), {
        status: 503,
        error: 'PAID_BUYER_UNRESOLVED_PAYMENT',
        neverSent: true,
      });
      assert.equal(seller.generations(), generations);
      assert.equal((await buyer.current().stop()).code, 0);
      assert.equal(await buyer.balance(), funded - DEPOSIT);

      let steps = 0;
      for (;;) {
        const withdraw = await buyer.run(['buyer', 'withdraw', '--yes']);
        if (withdraw.code === 0) break;
        assert.equal(withdraw.code, 2, withdraw.stdout + withdraw.stderr);
        assert.ok(
          ++steps < 4,
          'withdraw must finish in a bounded number of steps',
        );
        if (CLI_E2E.slowChain) await delay(CLI_E2E_SLOW_PACE.finalMs);
        await host.advance(
          (BATCH_SESSION_DEFAULTS.withdrawDelaySeconds + 10) * 1000,
        );
      }
      const [reconciled] = await buyer.pool();
      assert.equal(reconciled?.uncertain, false);
      assert.equal(
        reconciled?.stored?.snapshot.channelId,
        pending.snapshot.channelId,
      );
      assert.equal(reconciled?.stored?.snapshot.state, 'closed');
      assert.equal(reconciled?.refundedAtomic, String(DEPOSIT));
      assert.equal(await buyer.balance(), funded);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

async function legacyExpired(host: CliE2eHost) {
  const { sellers, buyer, funded, journal } = await legacyOpen(host, 2);
  const [first, second] = sellers as [Seller, Seller];
  for (const seller of sellers)
    assert.equal((await seller.current().stop()).code, 0);
  await host.advance(journal.terms.expiresAt + 1000 - Date.now());
  const writes = host.index.counts().writes;
  await second.start();
  await cliE2eUntil(
    async () => (host.index.counts().writes >= writes + 2 ? true : undefined),
    () => second.current().finished()?.stderr,
    'seller publication',
  );
  await buyer.start(['--seller', second.role.nodeId]);
  const reply = await buyer.ask('synthetic question for the second seller');
  assert.equal(reply.execution, 'paid');
  assert.equal(reply.payment?.cumulativeAtomic, '8');
  return { first, buyer, funded, journal };
}

async function refunded(buyer: Buyer, seller: Seller) {
  return cliE2eUntil(
    async () => {
      const entry = await row(buyer, seller);
      return entry?.stored?.snapshot.state === 'closed' &&
        entry.refundedAtomic !== '0'
        ? entry
        : undefined;
    },
    () => buyer.current().finished()?.stderr,
    'expired legacy channel refund',
  );
}

void test(
  'an expired adopted channel does not block another seller and its seller close is credited',
  OPTIONS,
  async () => {
    const host = await cliE2eHost(
      { [CLI_E2E_ENV.expiredCheckMs]: '500' },
      LEGACY,
    );
    try {
      const { first, buyer, funded } = await legacyExpired(host);
      await first.start();
      const closed = await refunded(buyer, first);
      assert.equal(closed.legacy, true);
      assert.equal(closed.refundedAtomic, String(DEPOSIT - 8n));
      assert.equal(closed.uncertain, false);
      assert.equal(await buyer.balance(), funded - 8n - DEPOSIT);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'an expired adopted channel its seller leaves open is withdrawn by the running buyer',
  OPTIONS,
  async () => {
    const host = await cliE2eHost(
      { [CLI_E2E_ENV.expiredCheckMs]: '500' },
      LEGACY,
    );
    try {
      const { first, buyer, funded } = await legacyExpired(host);
      const sent = host.chain.sent().length;
      await host.advance(BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs);
      await cliE2eUntil(
        async () => (host.chain.sent().length === sent + 1 ? true : undefined),
        () => buyer.current().finished()?.stderr,
        'buyer close request',
      );
      await host.advance(
        (BATCH_SESSION_DEFAULTS.withdrawDelaySeconds + 10) * 1000,
      );
      const closed = await refunded(buyer, first);
      assert.equal(closed.refundedAtomic, String(DEPOSIT));
      assert.equal(closed.uncertain, false);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
