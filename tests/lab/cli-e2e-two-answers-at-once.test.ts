import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { SELLER_DISCOVERY } from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';

import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { cliE2eSellerConfig } from '../support/cli-e2e-setup';
import {
  answered,
  engineThatStalls,
  STOP_OPTIONS as OPTIONS,
  READ_MS,
  stream,
  type Buyer,
} from '../support/cli-e2e-stop';
import { cliE2eUntil } from '../support/cli-e2e-wait';

const PLACES = 2;
const BUYERS = 3;
const LOOK_MS = 500;
const TWO_PUBLISH_CHECKS_MS = 2 * SELLER_DISCOVERY.tickMs;

async function money(buyer: Buyer) {
  const [row, ...others] = await buyer.pool();
  assert.equal(others.length, 0);
  const { cumulativeAtomic, reservedAtomic } = row!.stored!.snapshot;
  return { paid: BigInt(cumulativeAtomic), reserved: BigInt(reservedAtomic) };
}

void test(
  'a seller of two answers at once stays listed while full, keeps a third waiting for free and gives it the place of a stopped one',
  OPTIONS,
  async () => {
    const host = await cliE2eHost();
    const engine = engineThatStalls();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        engine.completion,
        {
          config: (indexUrl, engineUrl) =>
            [
              cliE2eSellerConfig(
                SOLANA_NETWORKS.MAINNET,
                indexUrl,
                engineUrl,
                CLI_E2E_OFFERS.PAID,
                CLI_E2E_PRICES.LOW,
              ),
              '[limits]',
              `max_concurrent_requests = ${PLACES}`,
              '',
            ].join('\n'),
        },
      );
      await cliE2eListed(host, seller);
      const buyers: Buyer[] = [];
      for (let index = 0; index < BUYERS; index++) {
        const buyer = await host.buyer([seller]);
        await buyer.start();
        answered(await buyer.ask('open'));
        buyers.push(buyer);
      }
      const [stopping, staying, waiting] = buyers as [Buyer, Buyer, Buyer];
      engine.stall(true);
      const cut = new AbortController();
      const first = await stream(stopping, 'first', cut.signal);
      const second = await stream(
        staying,
        'second',
        AbortSignal.timeout(READ_MS),
      );
      let gaps = 0;
      let missing = 0;
      const looksUntil = performance.now() + TWO_PUBLISH_CHECKS_MS;
      while (performance.now() < looksUntil) {
        const rows = await host.index.storage.list({
          model: CLI_E2E_MODEL,
          now: host.now(),
          limit: BUYERS,
          after: null,
        });
        const listed = rows.map((row) => row.nodeId);
        if (listed.length) assert.deepEqual(listed, [seller.role.nodeId]);
        gaps = listed.length ? 0 : gaps + 1;
        if (!listed.length) missing++;
        assert.ok(gaps < 2, 'the full seller left the list');
        assert.ok(missing < 3, 'the full seller left the list several times');
        await delay(LOOK_MS);
      }

      const unspent = await money(waiting);
      const generations = seller.generations();
      engine.stall(false);
      const third = waiting.ask('third');
      await delay(TWO_PUBLISH_CHECKS_MS);
      assert.deepEqual(await money(waiting), unspent);
      assert.deepEqual(seller.generations(), generations);

      const { paid } = await money(stopping);
      cut.abort();
      await first.rest().catch(() => undefined);
      await cliE2eUntil(
        async () => (await money(stopping)).paid > paid || undefined,
        () => seller.current().finished()?.stderr,
        'the stopped answer to be paid',
      );
      assert.equal((await money(stopping)).reserved, 0n);
      answered(await third);
      answered(await stopping.ask('again'));

      engine.finish();
      assert.match(await second.rest(), /\[DONE\]/u);
      assert.equal((await money(staying)).reserved, 0n);
    } finally {
      engine.finish();
      await host.close();
    }
  },
);
