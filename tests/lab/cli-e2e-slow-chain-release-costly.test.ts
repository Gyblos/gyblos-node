import assert from 'node:assert/strict';
import { test } from 'node:test';

import { usdcToAtomic } from '@gyblos/node/node-config-price';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { sellerChoice } from '../support/cli-e2e-cut-answer';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlow } from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { deposit } = CLI_E2E_SLOW;

const REMAINDER = 20_000n;
const MAX_TOKENS = 1024;
const atomic = (usd: string) => usdcToAtomic(usd).toString();

void test(
  'picking a seller whose question costs more than the wallet has left releases the idle channel instead of opening a useless one',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { LOW, HIGH } = CLI_E2E_PRICES;
    const host = await cliE2eHost();
    try {
      const first = await host.seller(CLI_E2E_OFFERS.PAID, LOW);
      const second = await host.seller(CLI_E2E_OFFERS.PAID, HIGH);
      const buyer = await host.buyer(
        [first, second],
        (config) => {
          config.request.maxAtomic = String(deposit);
          config.request.maxTokens = MAX_TOKENS;
          config.request.priceCeilings = {
            inputAtomicPerMtok: atomic(LOW.input),
            outputAtomicPerMtok: atomic(LOW.output),
          };
          config.session = {
            ...config.session!,
            depositAtomic: String(deposit),
          };
        },
        { desktopChosenPrices: true, usdcAtomic: deposit + REMAINDER },
      );
      cliE2eSlow(host);
      const before = host.chain.sent().length;
      const [open, close] = [1, 1];
      await buyer.start();
      const opened = await buyer.ask(
        'synthetic question',
        sellerChoice(first, LOW),
      );
      assert.equal(opened.execution, 'paid', paidReply(buyer, opened));
      assert.equal(await buyer.balance(), REMAINDER);

      await buyer.prepare(sellerChoice(second, HIGH));
      const other = await buyer.ask(
        'synthetic long question',
        sellerChoice(second, HIGH),
        MAX_TOKENS,
      );
      assert.equal(other.execution, 'paid', paidReply(buyer, other));
      assert.equal(host.chain.sent().length - before, open + close + open);
      const row = (await buyer.pool()).find(
        (entry) => entry.terms.sellerNodeId === second.role.nodeId,
      );
      assert.equal(row?.terms.depositAtomic, String(deposit));
      assert.equal(second.generations(), 1);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
