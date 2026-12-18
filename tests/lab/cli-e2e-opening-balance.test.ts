import assert from 'node:assert/strict';
import { test } from 'node:test';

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
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ONE_USDC = '1000000';
const WALLET_BELOW_DEPOSIT = 999_171n;
const WALLET_FOR_TWO_OPENINGS = 1_500_000n;
const atomic = (usd: string) => usdcToAtomic(usd).toString();
const listed = (usd: string) =>
  grossAtomicPerMtok(atomic(usd), PROTOCOL_FEE.bps);
const CEILINGS = {
  inputAtomicPerMtok: atomic(CLI_E2E_PRICES.LOW.input),
  outputAtomicPerMtok: atomic(CLI_E2E_PRICES.LOW.output),
};
const LISTED_LOW = {
  inputAtomicPerMtok: listed(CLI_E2E_PRICES.LOW.input),
  outputAtomicPerMtok: listed(CLI_E2E_PRICES.LOW.output),
};

function confirmedChoice(seller: {
  role: { owner: string; nodeId: string };
}): BuyerSellerChoice {
  return {
    owner: seller.role.owner,
    nodeId: seller.role.nodeId,
    modelId: CLI_E2E_MODEL,
    variant: null,
    quantization: null,
    contextTokens: CLI_E2E_CONTEXT_TOKENS,
    expiresAt: Date.now() + 10 * 60_000,
    ...LISTED_LOW,
  };
}

void test(
  'a wallet below the default deposit opens its channel with the whole balance and pays the question',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer(
        [seller],
        (config) => {
          config.request.maxAtomic = ONE_USDC;
          config.session = { ...config.session!, depositAtomic: ONE_USDC };
        },
        { usdcAtomic: WALLET_BELOW_DEPOSIT },
      );
      await buyer.start();
      const reply = await buyer.ask('short question one');
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.payment?.depositAtomic, String(WALLET_BELOW_DEPOSIT));
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.terms.depositAtomic, String(WALLET_BELOW_DEPOSIT));
      assert.equal(pool[0]!.stored?.snapshot?.state, 'open');
      assert.equal(await buyer.balance(), 0n);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'two sellers opened at once share a wallet short of two deposits: the second channel takes what the first left',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const sellers = [
        await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW),
        await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW),
      ];
      const buyer = await host.buyer(
        sellers,
        (config) => {
          config.request.maxAtomic = ONE_USDC;
          config.request.priceCeilings = CEILINGS;
          config.session = { ...config.session!, depositAtomic: ONE_USDC };
        },
        { desktopChosenPrices: true, usdcAtomic: WALLET_FOR_TWO_OPENINGS },
      );
      await buyer.start();
      const replies = await Promise.all(
        sellers.map((seller) =>
          buyer.ask('synthetic confirmed question', confirmedChoice(seller)),
        ),
      );
      for (const reply of replies)
        assert.equal(reply.execution, 'paid', JSON.stringify(reply));
      const pool = await buyer.pool();
      assert.equal(pool.length, 2);
      assert.deepEqual(pool.map((entry) => entry.terms.depositAtomic).sort(), [
        ONE_USDC,
        '500000',
      ]);
      assert.equal(await buyer.balance(), 0n);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
