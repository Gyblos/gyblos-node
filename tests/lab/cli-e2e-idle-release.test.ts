import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { test } from 'node:test';

import { PROTOCOL_FEE } from '@gyblos/config';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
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
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { contractCompletion, type Completion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ONE_USDC = '1000000';
const TWO_USDC = 2_000_000n;
const CASE_MS = 2 * CLI_E2E.caseMs;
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

type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;

function confirmedChoice(seller: Seller): BuyerSellerChoice {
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

const STEP_MS = 5_000;

void test(
  'a wallet locked in idle channels closes the least recently used one to open a channel for a new seller',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CASE_MS },
  async () => {
    const host = await cliE2eHost();
    try {
      const sellers = [
        await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW),
        await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW),
        await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW),
      ];
      const least = sellers[0]!;
      const middle = sellers[1]!;
      const newest = sellers[2]!;
      const buyer = await host.buyer(
        sellers,
        (config) => {
          config.request.maxAtomic = ONE_USDC;
          config.request.priceCeilings = CEILINGS;
          config.session = { ...config.session!, depositAtomic: ONE_USDC };
        },
        { desktopChosenPrices: true, usdcAtomic: TWO_USDC },
      );
      await buyer.start();
      for (const seller of [least, middle]) {
        const opened = await buyer.ask(
          'synthetic question that opens a channel',
          confirmedChoice(seller),
        );
        assert.equal(opened.execution, 'paid', JSON.stringify(opened));
        await host.advance(STEP_MS);
      }
      assert.equal(await buyer.balance(), 0n);

      const freed = await buyer.ask(
        'synthetic question for the new seller',
        confirmedChoice(newest),
      );
      assert.equal(freed.execution, 'paid', JSON.stringify(freed));
      const pool = await buyer.pool();
      const row = (seller: Seller) => {
        const entry = pool.find(
          (candidate) => candidate.terms.sellerNodeId === seller.role.nodeId,
        );
        assert.ok(entry?.stored, 'every seller keeps a pool row');
        return entry;
      };
      assert.equal(row(least).stored?.snapshot.state, 'closed');
      assert.equal(row(middle).stored?.snapshot.state, 'open');
      assert.equal(row(newest).stored?.snapshot.state, 'open');
      assert.equal(
        row(newest).terms.depositAtomic,
        row(least).refundedAtomic,
        'the new channel opens with exactly what the closed one returned',
      );
      assert.equal(await buyer.balance(), 0n);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'when every open channel has a request in flight, a question to a new seller is refused and closes nothing',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CASE_MS },
  async () => {
    const held: ServerResponse[] = [];
    const serve = contractCompletion('ok');
    let holding = false;
    const hold: Completion = (response) => {
      if (holding) held.push(response);
      else serve(response);
    };
    const host = await cliE2eHost();
    try {
      const busy = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        hold,
      );
      holding = true;
      const newcomer = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
      );
      const buyer = await host.buyer(
        [busy, newcomer],
        (config) => {
          config.request.maxAtomic = ONE_USDC;
          config.request.priceCeilings = CEILINGS;
          config.session = { ...config.session!, depositAtomic: ONE_USDC };
        },
        { desktopChosenPrices: true, usdcAtomic: 1_000_000n },
      );
      await buyer.start();
      void buyer
        .ask('synthetic question the seller holds', confirmedChoice(busy))
        .catch((error: unknown) => error);
      await cliE2eUntil(
        async () => (busy.generations() > 0 ? true : undefined),
        () => buyer.current().stderr() || undefined,
        'the held request reaches the seller',
      );
      await cliE2eUntil(
        async () => {
          host.chain.sync();
          return (await buyer.balance()) === 0n ? true : undefined;
        },
        () => buyer.current().stderr() || undefined,
        'the held deposit locks the whole wallet',
      );
      const sent = host.chain.sent().length;

      const refused = await buyer.ask(
        'synthetic question for the new seller',
        confirmedChoice(newcomer),
      );
      assert.deepEqual(refused, {
        status: 402,
        error: PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE,
        neverSent: true,
      });
      assert.equal(host.chain.sent().length, sent);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.stored?.snapshot.state, 'open');
      assert.notEqual(pool[0]!.requestId, null);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
      for (const response of held) response.destroy();
    } finally {
      await host.close();
    }
  },
);
