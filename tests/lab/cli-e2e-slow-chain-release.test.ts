import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { PROTOCOL_FEE } from '@gyblos/config';
import { usdcToAtomic } from '@gyblos/node/node-config-price';
import { grossAtomicPerMtok } from '@gyblos/protocol/payment-binding';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_CONTEXT_TOKENS,
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2ePrice,
} from '../support/cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { paidReply } from '../support/cli-e2e-seller-failures';
import {
  CLI_E2E_SLOW,
  cliE2eSlow,
  cliE2eSlowHost,
} from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { charge, deposit } = CLI_E2E_SLOW;

void test(
  'a wallet with one deposit asks two sellers in turn: each question is answered once and no money is shown twice',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { host, buyer, funded, paid } = await cliE2eSlowHost(2, deposit);
    const [first, second] = paid;
    assert.ok(first && second);
    try {
      await buyer.start(['--seller', first.role.nodeId]);
      const opened = await buyer.ask('synthetic question');
      assert.equal(opened.execution, 'paid', paidReply(buyer, opened));
      await buyer.current().stop();
      await buyer.start(['--seller', second.role.nodeId]);
      const other = await buyer.ask('synthetic other seller');
      assert.equal(other.execution, 'paid', paidReply(buyer, other));
      const money = await cliE2eMoney(host, buyer);
      assertCliE2eMoney(money, {
        funded,
        charged: charge * 2n,
        settled: charge,
      });
      const released = money.rows.find(
        (row) => row.sellerNodeId === first.role.nodeId,
      );
      assert.deepEqual(
        [released?.state, released?.returnsAtomic],
        ['closed', String(deposit - charge)],
      );
      await buyer.current().stop();
      await buyer.start(['--seller', first.role.nodeId]);
      const again = await buyer.ask('synthetic question after the release');
      assert.equal(again.execution, 'paid', paidReply(buyer, again));
      assert.equal(first.generations(), 2);
      assert.equal(second.generations(), 1);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

const REMAINDER = 20_000n;
const MAX_TOKENS = 1024;
const atomic = (usd: string) => usdcToAtomic(usd).toString();
const listed = (usd: string) =>
  grossAtomicPerMtok(atomic(usd), PROTOCOL_FEE.bps);

function picked(
  { owner, nodeId }: { owner: string; nodeId: string },
  price: CliE2ePrice,
) {
  return {
    owner,
    nodeId,
    modelId: CLI_E2E_MODEL,
    variant: null,
    quantization: null,
    contextTokens: CLI_E2E_CONTEXT_TOKENS,
    expiresAt: Date.now() + 10 * 60_000,
    inputAtomicPerMtok: listed(price.input),
    outputAtomicPerMtok: listed(price.output),
  };
}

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
        picked(first.role, LOW),
      );
      assert.equal(opened.execution, 'paid', paidReply(buyer, opened));
      assert.equal(await buyer.balance(), REMAINDER);

      await buyer.prepare(picked(second.role, HIGH));
      const other = await buyer.ask(
        'synthetic long question',
        picked(second.role, HIGH),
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

void test(
  'a question to a seller with an open channel is answered while the deposit of another seller is still returning',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { LOW } = CLI_E2E_PRICES;
    const host = await cliE2eHost();
    try {
      const idle = await host.seller(CLI_E2E_OFFERS.PAID, LOW);
      const open = await host.seller(CLI_E2E_OFFERS.PAID, LOW);
      const fresh = await host.seller(CLI_E2E_OFFERS.PAID, LOW);
      const buyer = await host.buyer([idle, open, fresh], undefined, {
        desktopChosenPrices: true,
        usdcAtomic: deposit * 2n,
      });
      cliE2eSlow(host);
      await buyer.start();
      for (const seller of [idle, open]) {
        const opened = await buyer.ask(
          'synthetic question',
          picked(seller.role, LOW),
        );
        assert.equal(opened.execution, 'paid', paidReply(buyer, opened));
      }
      const before = host.chain.sent().length;
      const released = buyer.ask(
        'synthetic question that needs a deposit',
        picked(fresh.role, LOW),
      );
      released.catch(() => undefined);
      while (host.chain.sent().length === before) await delay(50);
      const closing = performance.now();
      const other = await buyer.ask(
        'synthetic question meanwhile',
        picked(open.role, LOW),
      );
      const waited = performance.now() - closing;
      assert.equal(other.execution, 'paid', paidReply(buyer, other));
      assert.ok(waited < CLI_E2E_SLOW.finalMs, `waited ${waited} ms`);
      const answered = await released;
      assert.equal(answered.execution, 'paid', paidReply(buyer, answered));
      assert.deepEqual(
        [idle, open, fresh].map((seller) => seller.generations()),
        [1, 2, 1],
      );
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'two questions at once that each need the deposit of another seller are both answered, with one deposit each',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { LOW } = CLI_E2E_PRICES;
    const host = await cliE2eHost();
    try {
      const seller = () => host.seller(CLI_E2E_OFFERS.PAID, LOW);
      const [idle, other] = [await seller(), await seller()];
      const waiting = [await seller(), await seller()];
      const sellers = [idle, other, ...waiting];
      const buyer = await host.buyer(sellers, undefined, {
        desktopChosenPrices: true,
        usdcAtomic: deposit * 2n,
      });
      await buyer.start();
      const ask = async ({ role }: typeof idle) => {
        const reply = await buyer.ask('synthetic question', picked(role, LOW));
        assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
      };
      await ask(idle);
      await ask(other);
      cliE2eSlow(host);
      const before = host.chain.sent().length;
      await Promise.all(waiting.map(ask));
      const [closes, opens] = [2, 2];
      assert.equal(host.chain.sent().length - before, closes + opens);
      assert.deepEqual(
        sellers.map((asked) => asked.generations()),
        [1, 1, 1, 1],
      );
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
