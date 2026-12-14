import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { PROTOCOL_FEE } from '@gyblos/config';
import { usdcToAtomic } from '@gyblos/node/node-config-price';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { grossAtomicPerMtok } from '@gyblos/protocol/payment-binding';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_CONTEXT_TOKENS,
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { CONTRACT_TEXT } from '../support/engine-contract';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ANSWER = CONTRACT_TEXT.join('');
const DEPOSIT = 1_000_000n;
const atomic = (usd: string) => usdcToAtomic(usd).toString();
const listed = (usd: string) =>
  grossAtomicPerMtok(atomic(usd), PROTOCOL_FEE.bps);
const AUTO_CEILINGS = {
  inputAtomicPerMtok: atomic(CLI_E2E_PRICES.LOW.input),
  outputAtomicPerMtok: atomic(CLI_E2E_PRICES.LOW.output),
};
const LISTED = {
  inputAtomicPerMtok: listed(CLI_E2E_PRICES.HIGH.input),
  outputAtomicPerMtok: listed(CLI_E2E_PRICES.HIGH.output),
};

void test(
  'a seller confirmed in the desktop, listed above the auto ceilings, is answered and paid',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
      const buyer = await host.buyer(
        [paid],
        (config: BuyerSelectionConfig) => {
          config.request.priceCeilings = AUTO_CEILINGS;
        },
        { desktopChosenPrices: true },
      );
      const funded = await buyer.balance();
      await buyer.start();
      const sentBefore = host.chain.sent().length;
      const choice: BuyerSellerChoice = {
        owner: paid.role.owner,
        nodeId: paid.role.nodeId,
        modelId: CLI_E2E_MODEL,
        variant: null,
        quantization: null,
        contextTokens: CLI_E2E_CONTEXT_TOKENS,
        expiresAt: Date.now() + 10 * 60_000,
        ...LISTED,
      };

      const generationsBefore = paid.generations();
      const reply = await buyer.ask('synthetic confirmed question', choice);
      assert.equal(reply.status, 200, JSON.stringify(reply));
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.content, ANSWER);
      assert.equal(reply.payment?.verdict, 'approved');
      assert.equal(reply.payment?.depositAtomic, String(DEPOSIT));
      assert.equal(
        reply.payment?.approvedAtomic,
        reply.payment?.cumulativeAtomic,
      );
      assert.equal(paid.generations(), generationsBefore + 1);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.terms.sellerNodeId, paid.role.nodeId);
      assert.equal(pool[0]!.uncertain, false);
      assert.equal(host.chain.sent().length, sentBefore + 1);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
