import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { cliE2eApiKey } from '../support/cli-e2e-ask';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2ePrice,
} from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { cliE2eMoney } from '../support/cli-e2e-money';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlow } from '../support/cli-e2e-slow';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { deposit } = CLI_E2E_SLOW;
const HOUR_MS = 3_600_000;
const OPTIONS = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};

async function keyRig(price: CliE2ePrice) {
  const host = await cliE2eHost();
  const seller = await host.seller(CLI_E2E_OFFERS.PAID, price);
  const buyer = await host.buyer([seller], (config) => {
    config.request.maxAtomic = '9000';
    config.request.priceCeilings = {
      inputAtomicPerMtok: '200000000',
      outputAtomicPerMtok: '400000000',
    };
    config.session = { ...config.session!, lifetimeMs: HOUR_MS };
  });
  const funded = await buyer.balance();
  cliE2eSlow(host);
  await buyer.start();
  const key = await cliE2eApiKey(buyer, String(deposit));
  let asked = 0;
  const paid = async (from: Pick<typeof key, 'ask'>) => {
    const reply = await from.ask(`synthetic question ${++asked}`);
    assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
    return BigInt(reply.payment?.cumulativeAtomic ?? '0');
  };
  const state = async () => (await buyer.pool())[0]?.stored?.snapshot.state;
  return { host, seller, buyer, funded, key, paid, state };
}

for (const [ended, price, spend, waitMs] of [
  [
    'its seller closed it because nobody asked for ten minutes',
    CLI_E2E_PRICES.HIGH,
    BigInt(BATCH_SESSION_DEFAULTS.minSettlementAtomic),
    BATCH_SESSION_DEFAULTS.idleMs,
  ],
  ['its time ended', CLI_E2E_PRICES.LOW, 1n, HOUR_MS],
] as const)
  void test(
    `an API key without a continue limit is answered on a new channel after ${ended}`,
    OPTIONS,
    async () => {
      const { host, seller, buyer, funded, key, paid } = await keyRig(price);
      try {
        let spent = 0n;
        while (spent < spend) spent = await paid(key);
        const before = seller.generations();
        const sent = host.chain.sent().length;
        await host.advance(waitMs);
        await cliE2eUntil(
          async () => (host.chain.sent().length > sent ? true : undefined),
          () => buyer.current().stderr() || undefined,
          'the seller closes the channel',
        );
        await cliE2eListed(host, seller);
        const renewed = await paid(key);
        assert.ok(renewed <= spent);
        await paid(key);
        assert.equal(seller.generations(), before + 2);
        const { wallet, held } = await cliE2eMoney(host, buyer);
        assert.equal(wallet + held + spent, funded);
        const used = await key.listed();
        assert.equal(used?.reservedAtomic, '0');
        assert.equal(used?.spentAtomic, String(spent + 2n * renewed));
        assert.deepEqual(host.chain.errors(), []);
      } finally {
        await host.close();
      }
    },
  );

void test(
  'an API key waits for a question of the owner after gyblos buyer channels close, also when the buyer starts again',
  OPTIONS,
  async () => {
    const { host, seller, buyer, key, paid, state } = await keyRig(
      CLI_E2E_PRICES.LOW,
    );
    try {
      await paid(key);
      assert.equal((await buyer.current().stop()).code, 0);
      const closed = await buyer.run([
        'buyer',
        'channels',
        'close',
        seller.role.nodeId,
      ]);
      assert.equal(closed.code, 0, closed.stdout + closed.stderr);
      assert.equal(await state(), SESSION_STATES.CLOSED);
      await buyer.start();
      const refused = await key.ask('synthetic question after the close');
      assert.equal(refused.error, SESSION_CODES.CLOSED);
      assert.equal(refused.neverSent, true);
      assert.equal(seller.generations(), 1);
      await paid(buyer);
      await paid(key);
      assert.equal(seller.generations(), 3);
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);
