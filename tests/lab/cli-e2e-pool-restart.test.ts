import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { cliE2eSendGate } from '../support/cli-e2e-clock';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 1_000_000n;
const SMALL_DEPOSIT = 10_000n;
const CHARGE = 728n;
const STALE_CONNECTION_MS = 90_000;
const RETRY_MS = 5_000;
type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

async function served(buyer: Buyer, content: string) {
  const deadline = Date.now() + STALE_CONNECTION_MS;
  for (;;) {
    const reply = await buyer.ask(content);
    if (reply.error !== PAID_EXECUTION_CODES.INTERNAL || Date.now() > deadline)
      return reply;
    await delay(RETRY_MS);
  }
}

async function killDuringSend(
  host: CliE2eHost,
  buyer: Buyer,
  skip: number,
  content: string,
) {
  const gate = cliE2eSendGate(skip);
  host.chain.beforeSend(gate.hook);
  const asking = buyer.ask(content).catch(() => undefined);
  await gate.arrived;
  const held = await buyer.pool();
  const killed = await buyer.current().stop('SIGKILL');
  assert.equal(killed.signal, 'SIGKILL');
  assert.equal(await asking, undefined);
  const sent = host.chain.sent().length;
  gate.release();
  return { held, sent };
}

async function exhaustible(host: CliE2eHost) {
  const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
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
  await buyer.start();
  for (let index = 0; index < 2; index++)
    assert.equal((await buyer.ask('synthetic question')).execution, 'paid');
  const [exhausted] = await buyer.pool();
  assert.equal(
    exhausted?.stored?.snapshot.cumulativeAtomic,
    String(2n * CHARGE),
  );
  return { seller, buyer, funded, exhausted };
}

void test(
  'a buyer killed while its opening deposit lands reuses that one channel after restart',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      await buyer.start();
      const { held, sent } = await killDuringSend(
        host,
        buyer,
        0,
        'synthetic question during opening',
      );
      assert.equal(held.length, 1);
      assert.equal(held[0]!.uncertain, true);
      assert.equal(held[0]!.stored?.openingPending, true);
      const channel = held[0]!.stored?.snapshot.channelId;
      assert.ok(channel);

      await buyer.start();
      const reply = await served(buyer, 'synthetic question after restart');
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.payment?.cumulativeAtomic, '8');
      assert.equal(reply.payment?.continuation, undefined);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.stored?.snapshot.channelId, channel);
      assert.equal(pool[0]!.uncertain, false);
      assert.ok(host.chain.sent().length - sent <= 1);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a buyer killed while idle serves its next request on the same channel once the seller drops the dead connection',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      await buyer.start();
      assert.equal((await buyer.ask('synthetic question')).execution, 'paid');
      const sent = host.chain.sent().length;
      assert.equal((await buyer.current().stop('SIGKILL')).signal, 'SIGKILL');

      await buyer.start();
      const reply = await served(buyer, 'synthetic question after restart');
      assert.equal(reply.execution, 'paid', JSON.stringify(reply));
      assert.equal(reply.payment?.cumulativeAtomic, '16');
      const [row] = await buyer.pool();
      assert.equal(row?.uncertain, false);
      assert.equal(host.chain.sent().length, sent);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a buyer killed while the seller settles its exhausted channel opens another one with that seller without a withdraw',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const { seller, buyer, funded, exhausted } = await exhaustible(host);
      const { held } = await killDuringSend(
        host,
        buyer,
        0,
        'synthetic question after exhaustion',
      );
      assert.equal(held[0]!.uncertain, true);
      await buyer.start();
      const generations = seller.generations();
      const reply = await served(buyer, 'synthetic question after restart');
      assert.equal(reply.execution, 'paid', JSON.stringify(reply));
      assert.equal(reply.payment?.cumulativeAtomic, String(CHARGE));
      assert.equal(seller.generations(), generations + 1);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.notEqual(
        pool[0]!.stored?.snapshot.channelId,
        exhausted?.stored?.snapshot.channelId,
      );
      assert.equal(pool[0]!.uncertain, false);
      assert.equal(pool[0]!.requestId, null);
      assert.equal(await buyer.balance(), funded - 2n * CHARGE - SMALL_DEPOSIT);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'withdraw records a close the seller made while the buyer was off, with the exact amount returned',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const { buyer, funded, exhausted } = await exhaustible(host);
      const { held, sent } = await killDuringSend(
        host,
        buyer,
        0,
        'synthetic question after exhaustion',
      );
      assert.equal(held[0]!.uncertain, true);

      const withdraw = await buyer.run(['buyer', 'withdraw', '--yes']);
      assert.equal(withdraw.code, 0, withdraw.stdout + withdraw.stderr);
      const [closed] = await buyer.pool();
      assert.equal(
        closed?.stored?.snapshot.channelId,
        exhausted?.stored?.snapshot.channelId,
      );
      assert.equal(closed?.stored?.snapshot.state, 'closed');
      assert.equal(closed?.uncertain, false);
      assert.equal(closed?.refundedAtomic, String(SMALL_DEPOSIT - 2n * CHARGE));
      assert.equal(host.chain.sent().length, sent + 1);
      assert.equal(await buyer.balance(), funded - 2n * CHARGE);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a buyer killed while its replacement deposit lands serves the next request on that replacement after restart',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const { buyer, funded, exhausted } = await exhaustible(host);
      const { held, sent } = await killDuringSend(
        host,
        buyer,
        1,
        'synthetic question after exhaustion',
      );
      assert.equal(held[0]!.uncertain, true);
      assert.equal(held[0]!.stored?.openingPending, true);
      const replacement = held[0]!.stored?.snapshot.channelId;
      assert.notEqual(replacement, exhausted?.stored?.snapshot.channelId);

      await buyer.start();
      const reply = await served(buyer, 'synthetic question after restart');
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.payment?.cumulativeAtomic, String(CHARGE));
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.stored?.snapshot.channelId, replacement);
      assert.equal(pool[0]!.uncertain, false);
      assert.ok(host.chain.sent().length - sent <= 1);
      assert.equal(await buyer.balance(), funded - 2n * CHARGE - SMALL_DEPOSIT);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
