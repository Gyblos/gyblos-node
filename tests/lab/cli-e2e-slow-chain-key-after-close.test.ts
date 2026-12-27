import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import { CLI_E2E_PRICES } from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { cliE2eMoney } from '../support/cli-e2e-money';
import { HOUR_MS, keyRig, OPTIONS } from '../support/cli-e2e-slow-key';
import { cliE2eUntil } from '../support/cli-e2e-wait';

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
