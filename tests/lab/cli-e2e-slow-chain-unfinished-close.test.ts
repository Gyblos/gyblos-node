import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { cliE2eStart } from '../support/cli-e2e-process';
import { cliE2eSellerClose } from '../support/cli-e2e-seller-channel';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlowHost } from '../support/cli-e2e-slow';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { charge, deposit } = CLI_E2E_SLOW;

async function answeredOnce() {
  const slow = await cliE2eSlowHost();
  await slow.buyer.start();
  const first = await slow.buyer.ask('synthetic question');
  assert.equal(first.execution, 'paid', paidReply(slow.buyer, first));
  const [seller] = slow.paid;
  assert.ok(seller);
  return { ...slow, seller, prefix: seller.role.nodeId.slice(0, 8) };
}

async function closeKilledOnceSettled(
  slow: Awaited<ReturnType<typeof answeredOnce>>,
) {
  const { buyer, prefix, deposits } = slow;
  await buyer.current().stop();
  const sends = deposits();
  const close = cliE2eStart(['buyer', 'channels', 'close', prefix, '--yes'], {
    cwd: buyer.home.root,
    env: buyer.env,
  });
  await cliE2eUntil(
    async () => deposits() > sends || undefined,
    () => close.finished()?.stderr,
    'the settlement of the seller',
  );
  await close.stop('SIGKILL');
}

void test(
  'withdrawing a channel its seller already settled returns the money, although that settlement is not final yet',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const slow = await answeredOnce();
    const { host, buyer, funded } = slow;
    try {
      await closeKilledOnceSettled(slow);
      const withdrawn = await buyer.run(['buyer', 'withdraw', '--yes']);
      assert.equal(withdrawn.code, 0, withdrawn.stdout + withdrawn.stderr);
      const money = await cliE2eMoney(host, buyer);
      assertCliE2eMoney(money, { funded, charged: charge, settled: charge });
      assert.deepEqual(
        money.rows.map((row) => [row.state, row.returnsAtomic]),
        [['closed', String(deposit - charge)]],
      );
      assert.deepEqual(host.chain.errors(), []);
      assert.deepEqual(host.chain.failures(), []);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a buyer that ended while its channel was closing answers the next question of the same seller on a new channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const slow = await answeredOnce();
    const { host, buyer, funded, deposits } = slow;
    try {
      await closeKilledOnceSettled(slow);
      const sends = deposits();
      await buyer.start();
      const next = await buyer.ask('synthetic question after the close');
      assert.equal(next.execution, 'paid', paidReply(buyer, next));
      assert.equal(deposits(), sends + 1);
      const money = await cliE2eMoney(host, buyer);
      assert.equal(money.rows.length, 1);
      assert.equal(money.rows[0]?.state, 'open');
      assert.equal(money.wallet + money.held + charge, funded);
      assert.deepEqual(host.chain.errors(), []);
      assert.deepEqual(host.chain.failures(), []);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a question on a channel its seller has just closed is answered on a new channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const slow = await answeredOnce();
    const { host, buyer, seller, funded, deposits } = slow;
    try {
      assert.equal((await seller.current().stop()).code, 0);
      const sends = deposits();
      await cliE2eSellerClose(seller.home.environment, host.chain.url).catch(
        () => undefined,
      );
      assert.equal(deposits() > sends, true);
      const closed = deposits();
      await seller.start();
      const next = await buyer.ask('synthetic question after the close');
      assert.equal(next.execution, 'paid', paidReply(buyer, next));
      assert.equal(seller.generations(), 2);
      assert.equal(deposits(), closed + 1);
      const money = await cliE2eMoney(host, buyer);
      assert.equal(money.wallet + money.held + charge, funded);
      assert.deepEqual(host.chain.errors(), []);
      assert.deepEqual(host.chain.failures(), []);
    } finally {
      await host.close();
    }
  },
);
