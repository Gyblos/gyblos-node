import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { PROTOCOL_FEE } from '@gyblos/config';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { usdcToAtomic } from '@gyblos/node/node-config-price';
import { grossAtomicPerMtok } from '@gyblos/protocol/payment-binding';

import { cliE2eAllLanded } from '../support/cli-e2e-chain-pace';
import { repriceSeller } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_CONTEXT_TOKENS,
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import {
  cliE2eAnySeller,
  cliE2eIsListed,
  cliE2eListed,
} from '../support/cli-e2e-listed';
import { cliE2eTokenizer } from '../support/cli-e2e-tokenizer';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { contractCompletion, type Completion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const SILENT_MS = 25_000;
const RELISTING_MS = 200;
const SHORT_MS = 6_000;
const SHORT_WITH_DEPOSIT_MS = CLI_E2E.slowChain ? 30_000 : 10_000;
const CASE = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.hostMs,
};
type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;

async function hiddenSeller(
  sellers: number,
  work: (run: {
    host: CliE2eHost;
    buyer: Awaited<ReturnType<CliE2eHost['buyer']>>;
    known: Seller;
    others: Seller[];
  }) => Promise<void>,
) {
  let held: Promise<unknown> = Promise.resolve();
  const completion: Completion = (response) =>
    void held.then(() => contractCompletion('ok')(response));
  const host = await cliE2eHost();
  try {
    const paid: Seller[] = [];
    for (let index = 0; index < sellers; index++)
      paid.push(
        await host.seller(
          CLI_E2E_OFFERS.PAID,
          CLI_E2E_PRICES.LOW,
          undefined,
          completion,
        ),
      );
    const buyer = await host.buyer(paid, cliE2eAnySeller(host));
    for (const seller of paid) await cliE2eListed(host, seller);
    await buyer.start();
    let answer = () => {};
    held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const opening = buyer.ask('open');
    const known = await cliE2eUntil(
      async () => paid.find((seller) => seller.generations() > 0),
      () => paid[0]!.current().finished()?.stderr,
      'one seller to be answering',
    );
    host.index.hide(known.role.nodeId, SILENT_MS);
    answer();
    const reply = await opening;
    assert.equal(reply.execution, 'paid', JSON.stringify(reply.error));
    assert.equal(known.generations(), 1);
    assert.equal(await cliE2eIsListed(host, known), false);
    await work({
      host,
      buyer,
      known,
      others: paid.filter((seller) => seller !== known),
    });
  } finally {
    await host.close();
  }
}

void test(
  'a seller missing from the public list keeps its buyer: no second deposit with a listed seller',
  CASE,
  () =>
    hiddenSeller(2, async ({ host, buyer, known, others }) => {
      const sent = host.chain.sent().length;
      for (const question of ['second', 'third']) {
        const reply = await buyer.ask(question);
        assert.equal(reply.execution, 'paid', JSON.stringify(reply.error));
      }
      assert.equal(await cliE2eIsListed(host, known), false);
      assert.equal(known.generations(), 3);
      assert.equal(others[0]!.generations(), 0);
      await cliE2eAllLanded();
      assert.equal(host.chain.sent().length, sent);
      assert.equal((await buyer.pool()).length, 1);
    }),
);

void test(
  'a seller missing from the public list that raised its price above the limit is refused and paid nothing',
  CASE,
  () =>
    hiddenSeller(1, async ({ host, buyer, known }) => {
      const sent = host.chain.sent().length;
      const [before] = await buyer.pool();
      await repriceSeller(host, known, CLI_E2E_PRICES.HIGH);
      const reply = await buyer.ask('after the rise');
      assert.equal(reply.error, SELLER_SELECTION_CODES.PRICE_ABOVE_BUDGET);
      assert.equal(reply.neverSent, true);
      assert.equal(await cliE2eIsListed(host, known), false);
      assert.equal(known.generations(), 1);
      await cliE2eAllLanded();
      assert.equal(host.chain.sent().length, sent);
      const [after] = await buyer.pool();
      assert.equal(
        after?.stored?.snapshot.cumulativeAtomic,
        before?.stored?.snapshot.cumulativeAtomic,
      );
    }),
);

void test(
  'a seller that really left costs one short try and the question fails with its reason',
  CASE,
  (t) =>
    hiddenSeller(1, async ({ buyer, known }) => {
      await known.current().stop();
      const refused = async (question: string) => {
        const started = performance.now();
        const reply = await buyer.ask(question);
        assert.equal(reply.neverSent, true);
        return { error: reply.error, spent: performance.now() - started };
      };
      const first = await refused('first after leaving');
      const second = await refused('second after leaving');
      t.diagnostic(`${JSON.stringify(first)} ${JSON.stringify(second)}`);
      assert.equal(first.error, SELLER_SELECTION_CODES.NO_CANDIDATES);
      assert.ok(first.spent < SHORT_MS, `${first.spent} ms`);
      assert.equal(second.error, SELLER_SELECTION_CODES.NO_CANDIDATES);
      assert.ok(second.spent < first.spent, `${second.spent} ms`);
    }),
);

void test(
  'a seller that really left costs one short try and the question goes to a listed seller',
  CASE,
  (t) =>
    hiddenSeller(2, async ({ buyer, known, others }) => {
      await known.current().stop();
      const started = performance.now();
      const reply = await buyer.ask('after leaving');
      const spent = performance.now() - started;
      t.diagnostic(`${Math.round(spent)} ms`);
      assert.equal(reply.execution, 'paid', JSON.stringify(reply.error));
      assert.equal(others[0]!.generations(), 1);
      assert.ok(spent < SHORT_WITH_DEPOSIT_MS, `${spent} ms`);
    }),
);

const listedPrice = (usd: string) =>
  grossAtomicPerMtok(usdcToAtomic(usd).toString(), PROTOCOL_FEE.bps);

const choose = (seller: Seller) => ({
  owner: seller.role.owner,
  nodeId: seller.role.nodeId,
  modelId: CLI_E2E_MODEL,
  variant: null,
  quantization: null,
  contextTokens: CLI_E2E_CONTEXT_TOKENS,
  expiresAt: Date.now() + 600_000,
  inputAtomicPerMtok: listedPrice(CLI_E2E_PRICES.HIGH.input),
  outputAtomicPerMtok: listedPrice(CLI_E2E_PRICES.HIGH.output),
});

function twoQuestionChannels(host: CliE2eHost) {
  return (config: BuyerSelectionConfig) => {
    cliE2eAnySeller(host)(config);
    config.request.maxAtomic = '9000';
    config.request.priceCeilings = {
      inputAtomicPerMtok: '200000000',
      outputAtomicPerMtok: '400000000',
    };
    config.session = {
      ...config.session!,
      depositAtomic: '10000',
      renewalBudgetAtomic: '100000',
    };
  };
}

void test(
  'a seller missing from the public list whose channel cannot cover the question gets no new deposit',
  CASE,
  async () => {
    let held: Promise<unknown> = Promise.resolve();
    const tokenizer = await cliE2eTokenizer();
    const host = await cliE2eHost(tokenizer.env);
    const paid = () =>
      host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
        undefined,
        (response) => void held.then(() => contractCompletion('ok')(response)),
      );
    try {
      const funded = await paid();
      const spent = await paid();
      const buyer = await host.buyer(
        [funded, spent],
        twoQuestionChannels(host),
        { desktopChosenPrices: false },
      );
      for (const seller of [funded, spent]) await cliE2eListed(host, seller);
      await buyer.start();
      for (const seller of [funded, spent]) {
        const reply = await buyer.ask('open', choose(seller));
        assert.equal(reply.execution, 'paid', JSON.stringify(reply.error));
        await cliE2eListed(host, seller);
      }
      let answer = () => {};
      held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const last = buyer.ask('spend the channel', choose(spent));
      await cliE2eUntil(
        async () => spent.generations() === 2 || undefined,
        () => spent.current().finished()?.stderr,
        'the seller to be answering',
      );
      host.index.hide(spent.role.nodeId, SILENT_MS);
      answer();
      assert.equal((await last).execution, 'paid');
      const sent = host.chain.sent().length;
      const reply = await buyer.ask('any seller');
      assert.equal(await cliE2eIsListed(host, spent), false);
      assert.equal(reply.execution, 'paid', JSON.stringify(reply.error));
      await cliE2eAllLanded();
      assert.equal(host.chain.sent().length, sent);
      assert.equal(funded.generations(), 2);
      assert.equal(spent.generations(), 2);
    } finally {
      await host.close();
      await tokenizer.close();
    }
  },
);

void test(
  'a seller whose channel runs out just before the public list shows it again gets its new deposit a second later',
  CASE,
  async () => {
    let held: Promise<unknown> = Promise.resolve();
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
        undefined,
        (response) => void held.then(() => contractCompletion('ok')(response)),
      );
      const buyer = await host.buyer([seller], twoQuestionChannels(host));
      await cliE2eListed(host, seller);
      await buyer.start();
      assert.equal((await buyer.ask('open')).execution, 'paid');
      await cliE2eListed(host, seller);
      const channels = async () =>
        (await buyer.pool()).map(({ stored }) => stored?.snapshot.channelId);
      const [spent] = await channels();
      let answer = () => {};
      held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const last = buyer.ask('spend the channel');
      await cliE2eUntil(
        async () => seller.generations() === 2 || undefined,
        () => seller.current().finished()?.stderr,
        'the seller to be answering',
      );
      host.index.hide(seller.role.nodeId, RELISTING_MS);
      answer();
      assert.equal((await last).execution, 'paid');
      assert.deepEqual(await channels(), [spent]);
      const reply = await buyer.ask('needs a new deposit');
      assert.equal(reply.execution, 'paid', JSON.stringify(reply.error));
      const renewed = await channels();
      assert.equal(renewed.length, 1);
      assert.notEqual(renewed[0], spent);
      assert.equal(seller.generations(), 3);
    } finally {
      await host.close();
    }
  },
);
