import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';

import { repriceSeller } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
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
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { contractCompletion, type Completion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const SILENT_MS = 25_000;
const SHORT_MS = 6_000;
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
      async () => {
        for (const seller of paid)
          if (!(await cliE2eIsListed(host, seller))) return seller;
        return undefined;
      },
      () => paid[0]!.current().finished()?.stderr,
      'the answering seller to publish that it is busy',
    );
    host.index.slowPublications(SILENT_MS);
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
      assert.ok(spent < SHORT_MS, `${spent} ms`);
    }),
);
