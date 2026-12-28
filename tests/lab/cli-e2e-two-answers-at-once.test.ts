import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { SELLER_DISCOVERY } from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { SELLER_PUBLIC_RECORDS } from '@gyblos/node/constants';
import {
  PUBLIC_RECORD_KINDS,
  type PublicRecordKind,
} from '@gyblos/protocol/constants';

import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eIsListed, cliE2eListed } from '../support/cli-e2e-listed';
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

const { CATALOG, PRESENCE, WITHDRAWAL } = PUBLIC_RECORD_KINDS;
const PLACES = 2;
const BUYERS = 3;
const TWO_PUBLISH_CHECKS_MS = 2 * SELLER_DISCOVERY.tickMs;

async function money(buyer: Buyer) {
  const [row, ...others] = await buyer.pool();
  assert.equal(others.length, 0);
  const { cumulativeAtomic, reservedAtomic } = row!.stored!.snapshot;
  return { paid: BigInt(cumulativeAtomic), reserved: BigInt(reservedAtomic) };
}

function acceptedRecords({ index: { storage } }: CliE2eHost) {
  const kinds: PublicRecordKind[] = [];
  const { put } = storage;
  storage.put = async (entry) => {
    const accepted = await put(entry);
    if (accepted) kinds.push(entry.kind);
    return accepted;
  };
  return kinds;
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
      const records = acceptedRecords(host);
      const stayed = () =>
        assert.ok(!records.includes(WITHDRAWAL), 'the full seller withdrew');
      engine.stall(true);
      const cut = new AbortController();
      const first = await stream(stopping, 'first', cut.signal);
      const second = await stream(
        staying,
        'second',
        AbortSignal.timeout(READ_MS),
      );
      const full = records.length;
      const renewed = () => {
        const at = records.indexOf(CATALOG, full);
        return at >= 0 && records.includes(PRESENCE, at);
      };
      const { catalog } = (await host.index.storage.state(seller.role.nodeId))!;
      const due = catalog!.expiresAt - SELLER_PUBLIC_RECORDS.renewBeforeMs;
      await host.advance(Math.max(0, due - host.now()));
      await cliE2eUntil(
        async () => records.includes(WITHDRAWAL) || renewed() || undefined,
        () => seller.current().finished()?.stderr,
        'the full seller to publish a new catalog and its presence',
      );
      stayed();
      assert.equal(await cliE2eIsListed(host, seller), true);

      const unspent = await money(waiting);
      const generations = seller.generations();
      engine.stall(false);
      const third = waiting.ask('third');
      await delay(TWO_PUBLISH_CHECKS_MS);
      assert.deepEqual(await money(waiting), unspent);
      assert.deepEqual(seller.generations(), generations);
      stayed();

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
