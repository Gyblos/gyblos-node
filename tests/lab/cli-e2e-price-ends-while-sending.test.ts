import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  CLI_E2E,
  CLI_E2E_ENV,
  CLI_E2E_PRICE_ENDED,
} from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { CLI_E2E_SLOW, cliE2eSlow } from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'a question whose price ends on its way to the seller is answered on the channel it has, and says what happened when the new price ends too',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gyb-price-ends-'));
    const refusing = join(directory, 'method');
    const host = await cliE2eHost({ [CLI_E2E_ENV.refusedMethod]: refusing });
    const endPrices = (times: number) =>
      writeFile(
        refusing,
        Array(times)
          .fill(`${BATCH_METHODS.EXECUTE} ${CLI_E2E_PRICE_ENDED}`)
          .join('\n'),
      );
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer([seller]);
      cliE2eSlow(host);
      await buyer.start();
      const opened = await buyer.ask('synthetic question');
      assert.equal(opened.execution, 'paid', JSON.stringify(opened));
      const sent = host.chain.sent().length;
      const paid = async (answers: bigint) => {
        const rows = await buyer.pool();
        assert.equal(rows.length, 1);
        const { snapshot, pending } = rows[0]!.stored!;
        assert.equal(pending, false);
        assert.equal(
          snapshot.cumulativeAtomic,
          String(answers * CLI_E2E_SLOW.charge),
        );
        assert.equal(host.chain.sent().length, sent);
      };

      await endPrices(1);
      const again = await buyer.ask('synthetic question asked again');
      assert.equal(again.execution, 'paid', JSON.stringify(again));
      await paid(2n);

      await endPrices(2);
      const refused = await buyer.ask('synthetic question refused twice');
      assert.equal(refused.error, SESSION_CODES.REQUEST_DECLINED);
      assert.equal(refused.neverSent, false);
      await paid(2n);

      const next = await buyer.ask('synthetic question after that');
      assert.equal(next.execution, 'paid', JSON.stringify(next));
      await paid(3n);
      assert.equal(seller.generations(), 3);
      assert.deepEqual(host.chain.errors(), []);

      assert.equal((await buyer.current().stop()).code, 0);
      await endPrices(2);
      const chat = await buyer.run(['buyer', 'chat'], ['hello', '/exit']);
      assert.equal(
        (chat.stdout + chat.stderr).split('You: ').at(-1),
        `\nError: ${SESSION_CODES.REQUEST_DECLINED}\nThe seller declined this question and charged nothing. Ask again.\n`,
      );
      await paid(3n);
      assert.equal(seller.generations(), 3);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
