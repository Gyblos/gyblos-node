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
const LISTED_LOW = {
  inputAtomicPerMtok: listed(CLI_E2E_PRICES.LOW.input),
  outputAtomicPerMtok: listed(CLI_E2E_PRICES.LOW.output),
};

function confirmedChoice(
  paid: { role: { owner: string; nodeId: string } },
  prices: { inputAtomicPerMtok: string; outputAtomicPerMtok: string } = LISTED,
): BuyerSellerChoice {
  return {
    owner: paid.role.owner,
    nodeId: paid.role.nodeId,
    modelId: CLI_E2E_MODEL,
    variant: null,
    quantization: null,
    contextTokens: CLI_E2E_CONTEXT_TOKENS,
    expiresAt: Date.now() + 10 * 60_000,
    ...prices,
  };
}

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
      const generationsBefore = paid.generations();
      const reply = await buyer.ask(
        'synthetic confirmed question',
        confirmedChoice(paid),
      );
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

void test(
  'without the desktop chosen-prices flag, the same confirmed choice above the auto ceilings is refused before any send',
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
        { desktopChosenPrices: false },
      );
      const funded = await buyer.balance();
      await buyer.start();
      const sentBefore = host.chain.sent().length;
      const generationsBefore = paid.generations();
      const reply = await buyer.ask(
        'synthetic confirmed question',
        confirmedChoice(paid),
      );
      assert.equal(reply.status, 503, JSON.stringify(reply));
      assert.equal(reply.error, 'PINNED_SELLER_REJECTED');
      assert.equal(reply.neverSent, true);
      assert.equal(paid.generations(), generationsBefore);
      assert.equal(host.chain.sent().length, sentBefore);
      assert.equal(await buyer.balance(), funded);
      assert.deepEqual(await buyer.pool(), []);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a seller that reprices below its confirmed choice is answered and paid at the lower price',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer(
        [paid],
        (config: BuyerSelectionConfig) => {
          config.request.priceCeilings = AUTO_CEILINGS;
        },
        { desktopChosenPrices: true },
      );
      await buyer.start();
      const generationsBefore = paid.generations();
      const reply = await buyer.ask(
        'synthetic confirmed question',
        confirmedChoice(paid),
      );
      assert.equal(reply.status, 200, JSON.stringify(reply));
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.content, ANSWER);
      assert.equal(reply.payment?.approvedAtomic, '8');
      assert.equal(reply.payment?.expectedAtomic, '8');
      assert.equal(paid.generations(), generationsBefore + 1);
      assert.equal((await buyer.pool()).length, 1);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a confirmed paid listing whose seller now offers the model free is answered on the free route with no payment',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(CLI_E2E_OFFERS.FREE);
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
      const generationsBefore = paid.generations();
      const reply = await buyer.ask(
        'synthetic confirmed question',
        confirmedChoice(paid),
      );
      assert.equal(reply.status, 200, JSON.stringify(reply));
      assert.equal(reply.execution, 'free');
      assert.equal(reply.content, ANSWER);
      assert.equal(paid.generations(), generationsBefore + 1);
      assert.equal(host.chain.sent().length, sentBefore);
      assert.equal(await buyer.balance(), funded);
      assert.deepEqual(await buyer.pool(), []);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a seller that reprices above its confirmed choice is refused as a price change before any send, with the old and new prices',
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
      const generationsBefore = paid.generations();
      const reply = await buyer.ask(
        'synthetic confirmed question',
        confirmedChoice(paid, LISTED_LOW),
      );
      assert.equal(reply.status, 400, JSON.stringify(reply));
      assert.equal(reply.error, 'PAYMENT_SESSION_PRICE_CHANGED');
      assert.equal(reply.neverSent, true);
      assert.deepEqual(reply.priceChange, {
        verdict: 'rise',
        input: {
          listed_atomic_per_mtok: LISTED_LOW.inputAtomicPerMtok,
          live_atomic_per_mtok: LISTED.inputAtomicPerMtok,
          change_basis_points: 990_000,
        },
        output: {
          listed_atomic_per_mtok: LISTED_LOW.outputAtomicPerMtok,
          live_atomic_per_mtok: LISTED.outputAtomicPerMtok,
          change_basis_points: 990_000,
        },
      });
      assert.equal(paid.generations(), generationsBefore);
      assert.equal(host.chain.sent().length, sentBefore);
      assert.equal(await buyer.balance(), funded);
      assert.deepEqual(await buyer.pool(), []);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a seller that keeps the prices it confirmed is answered and paid',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer(
        [paid],
        (config: BuyerSelectionConfig) => {
          config.request.priceCeilings = AUTO_CEILINGS;
        },
        { desktopChosenPrices: true },
      );
      await buyer.start();
      const generationsBefore = paid.generations();
      const reply = await buyer.ask(
        'synthetic confirmed question',
        confirmedChoice(paid, LISTED_LOW),
      );
      assert.equal(reply.status, 200, JSON.stringify(reply));
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.content, ANSWER);
      assert.equal(paid.generations(), generationsBefore + 1);
      assert.equal((await buyer.pool()).length, 1);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
