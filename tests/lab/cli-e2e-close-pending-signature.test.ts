import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { atomicToUsdc } from '@gyblos/node/node-config-price';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';

import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { CLI_E2E_SLOW, cliE2eSlow } from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { charge, deposit } = CLI_E2E_SLOW;
const PREFIX_CHARS = 8;
const WITHDRAW_RUNS = 6;
const RETRY_AFTER = /"retryAfterSeconds":(\d+)\}\n$/;

const retryAfterMs = (stdout: string) => {
  const [, seconds] = RETRY_AFTER.exec(stdout) ?? [];
  assert.ok(seconds, stdout);
  return Number(seconds) * 1000;
};

async function unacknowledged(slow: boolean) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-close-'));
  const refusing = join(directory, 'refusing');
  const host = await cliE2eHost({ [CLI_E2E_ENV.refusedMethod]: refusing });
  const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
  const buyer = await host.buyer([seller]);
  const funded = await buyer.balance();
  await buyer.start();
  assert.equal((await buyer.ask('first question')).status, 200);
  if (slow) cliE2eSlow(host);
  await writeFile(refusing, BATCH_METHODS.APPROVE);
  assert.equal((await buyer.ask('second question')).status, 200);
  const [row] = await buyer.pool();
  assert.equal(row?.uncertain, true);
  assert.equal(row?.stored?.recoverable, true);
  assert.equal((await buyer.current().stop()).code, 0);
  return {
    host,
    seller,
    buyer,
    funded,
    prefix: seller.role.nodeId.slice(0, PREFIX_CHARS),
    accept: () => rm(refusing),
    exact: async (charged: bigint, settled: bigint) =>
      assertCliE2eMoney(await cliE2eMoney(host, buyer), {
        funded,
        charged,
        settled,
      }),
    close: async () => {
      await host.close();
      await rm(directory, { recursive: true });
    },
  };
}

const options = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};
for (const [chain, slow] of [
  ['a chain that is final at once', false],
  ['a slow chain', true],
] as const) {
  void test(
    `gyblos buyer channels close sends the pending signature first and pays every answer, on ${chain}`,
    options,
    async () => {
      const f = await unacknowledged(slow);
      try {
        await f.accept();
        const closed = await f.buyer.run([
          'buyer',
          'channels',
          'close',
          f.prefix,
        ]);
        assert.equal(closed.code, 0, closed.stdout + closed.stderr);
        assert.match(
          closed.stdout,
          new RegExp(
            `Spent: ${atomicToUsdc(2n * charge)} USDC \\(paid to the seller\\)\\nReturned to the wallet: ${atomicToUsdc(deposit - 2n * charge)} USDC`,
          ),
        );
        await f.exact(2n * charge, 2n * charge);
      } finally {
        await f.close();
      }
    },
  );

  void test(
    `when the seller still refuses the signature, the command that gyblos buyer channels close names returns the deposit, on ${chain}`,
    options,
    async () => {
      const f = await unacknowledged(slow);
      try {
        const refused = await f.buyer.run([
          'buyer',
          'channels',
          'close',
          f.prefix,
        ]);
        assert.equal(refused.code, 1, refused.stdout + refused.stderr);
        assert.equal(
          refused.stderr,
          `The channel with seller ${f.prefix} has an uncertain payment; nothing was closed. Reconcile it first with \`gyblos buyer withdraw\`.\n`,
        );
        const withdraw = ['buyer', 'withdraw', '--yes'];
        let step = await f.buyer.run(withdraw);
        for (let tries = 0; step.code === 2 && tries < WITHDRAW_RUNS; tries++) {
          await f.host.advance(retryAfterMs(step.stdout));
          step = await f.buyer.run(withdraw);
        }
        assert.equal(step.code, 0, step.stdout + step.stderr);
        const money = await cliE2eMoney(f.host, f.buyer);
        assert.equal(money.held, 0n);
        assert.equal(money.wallet, f.funded);
      } finally {
        await f.close();
      }
    },
  );
}
