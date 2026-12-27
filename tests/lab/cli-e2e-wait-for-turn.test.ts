import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { CONTROL_CODES, MODEL_IDS } from '@gyblos/protocol/constants';

import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
  type CliE2ePrice,
} from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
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
import { startFakeOpenAi } from '../support/fake-openai';

const ONE_AT_ONCE = '\n[limits]\nmax_concurrent_requests = 1\n';
const FREE_MODEL = MODEL_IDS.GEMMA_4_26B;
const QUIET_MS = 3_000;
const FREED_MS = 8_000;
const SOON_MS = 50_000;

type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;
type Engine = ReturnType<typeof engineThatStalls>;

void test('cleanup can finish a stalling engine again before the socket closes', async (t) => {
  const engine = engineThatStalls();
  engine.stall(true);
  const failures: Error[] = [];
  const server = await startFakeOpenAi((response) => {
    response.on('error', (error) => failures.push(error));
    engine.completion(response);
    engine.finish();
    engine.finish();
  });
  t.after(() => server.close());
  const response = await fetch(server.base + '/chat/completions', {
    method: 'POST',
  });
  assert.match(await response.text(), /\[DONE\]/u);
  assert.deepEqual(failures, []);
});

async function hosted(
  t: TestContext,
  use: (host: CliE2eHost, engine: () => Engine) => Promise<void>,
) {
  const host = await cliE2eHost();
  const engines: Engine[] = [];
  try {
    await use(host, () => {
      const engine = engineThatStalls();
      engines.push(engine);
      return engine;
    });
    assert.deepEqual(host.chain.errors(), []);
    t.diagnostic(`${host.chain.sent().length} transactions`);
  } finally {
    for (const engine of engines) engine.finish();
    await host.close();
  }
}

const paidSeller = (
  host: CliE2eHost,
  engine: Engine,
  { price = CLI_E2E_PRICES.LOW as CliE2ePrice, limits = ONE_AT_ONCE } = {},
) =>
  host.seller(CLI_E2E_OFFERS.PAID, price, undefined, engine.completion, {
    config: (indexUrl, engineUrl) =>
      cliE2eSellerConfig(
        SOLANA_NETWORKS.MAINNET,
        indexUrl,
        engineUrl,
        CLI_E2E_OFFERS.PAID,
        price,
      ) + limits,
  });

async function started(
  host: CliE2eHost,
  sellers: readonly Seller[],
  adjust?: (config: BuyerSelectionConfig) => void,
) {
  const buyer = await host.buyer(sellers, adjust);
  await buyer.start();
  return buyer;
}

async function occupy(engine: Engine, buyer: Buyer) {
  engine.stall(true);
  const answer = await stream(buyer, 'long', AbortSignal.timeout(READ_MS));
  engine.stall(false);
  return answer;
}

const sawBusy = (buyer: Buyer) =>
  cliE2eUntil(
    async () =>
      buyer.current().stderr().includes(CONTROL_CODES.BUSY) || undefined,
    () => buyer.current().finished()?.stderr,
    'the buyer finds the seller busy',
  );

for (const [name, channel, anySeller, leftMs, limits] of [
  ['with its own channel, from the list', true, true, 20_000],
  ['with no channel, from the list', false, true, 5_000],
  ['with no channel, of its only seller', false, false, 5_000],
  ['for a seller with nothing configured', false, true, 5_000, ''],
] as const satisfies [string, boolean, boolean, number, string?][])
  void test(
    `a question ${name}, waits for the ${leftMs / 1000} s a seller still needs for another buyer`,
    OPTIONS,
    (t) =>
      hosted(t, async (host, newEngine) => {
        const engine = newEngine();
        const seller = await paidSeller(host, engine, { limits });
        await cliE2eListed(host, seller);
        const known = await started(host, [seller]);
        const late = await started(
          host,
          [seller],
          anySeller ? cliE2eAnySeller(host) : undefined,
        );
        answered(await known.ask('open'));
        if (channel) answered(await late.ask('open'));
        const funds = await late.balance();
        const before = seller.generations();
        const long = await occupy(engine, known);
        const asking = late.ask('late');
        await delay(leftMs);
        assert.equal(await late.balance(), funds);
        assert.equal((await late.pool()).length, channel ? 1 : 0);
        assert.equal(seller.generations(), before + 1);
        const freed = performance.now();
        engine.finish();
        answered(await asking);
        t.diagnostic(`answered ${Math.round(performance.now() - freed)} ms`);
        assert.match(await long.rest(), /\[DONE\]/u);
        assert.equal(seller.generations(), before + 2);
        assert.equal((await late.pool()).length, 1);
      }),
  );

void test(
  'a question goes to another seller that can answer, at once or as soon as one is free',
  OPTIONS,
  (t) =>
    hosted(t, async (host, newEngine) => {
      const [cheap, dear] = [newEngine(), newEngine()];
      const first = await paidSeller(host, cheap);
      const second = await paidSeller(host, dear, {
        price: CLI_E2E_PRICES.MID,
      });
      const known = await started(host, [first]);
      const other = await started(host, [second]);
      const late = await started(host, [first, second], (config) => {
        delete config.pinnedNodeId;
      });
      answered(await known.ask('open'));
      answered(await other.ask('open'));
      const long = await occupy(cheap, known);
      const untouched = first.generations();
      answered(await late.ask('one is free'));
      await occupy(dear, other);
      const asking = late.ask('both are busy');
      await delay(QUIET_MS);
      dear.finish();
      answered(await asking);
      assert.equal(first.generations(), untouched);
      cheap.finish();
      assert.match(await long.rest(), /\[DONE\]/u);
    }),
);

void test(
  'a question refused by a seller that gave its price goes to another seller as soon as one is free',
  OPTIONS,
  (t) =>
    hosted(t, async (host, newEngine) => {
      const [cheap, dear] = [newEngine(), newEngine()];
      const first = await paidSeller(host, cheap);
      const second = await paidSeller(host, dear);
      const known = await started(host, [first]);
      const other = await started(host, [second]);
      const late = await started(host, [first, second], (config) => {
        delete config.pinnedNodeId;
      });
      answered(await known.ask('open'));
      answered(await other.ask('open'));
      await occupy(dear, other);
      const occupied = new Promise<void>((resolve, reject) => {
        host.chain.beforeSend(async () => {
          host.chain.beforeSend(async () => undefined);
          await occupy(cheap, known).then(() => resolve(), reject);
        });
      });
      const [kept, taken] = [first.generations(), second.generations()];
      const asking = late.ask('refused after its price');
      await occupied;
      await delay(FREED_MS);
      assert.equal(second.generations(), taken);
      const freed = performance.now();
      dear.finish();
      answered(await asking);
      const waited = performance.now() - freed;
      t.diagnostic(`answered ${Math.round(waited)} ms after the place`);
      assert.ok(waited < SOON_MS);
      assert.equal(first.generations(), kept + 1);
      assert.equal(second.generations(), taken + 1);
    }),
);

void test(
  'a question given up while it waits is never sent and leaves nothing taken',
  OPTIONS,
  (t) =>
    hosted(t, async (host, newEngine) => {
      const engine = newEngine();
      const seller = await paidSeller(host, engine);
      const known = await started(host, [seller]);
      const late = await started(host, [seller]);
      answered(await known.ask('open'));
      const funds = await late.balance();
      const long = await occupy(engine, known);
      const generations = seller.generations();
      const cut = new AbortController();
      const asking = stream(late, 'given up', cut.signal);
      await sawBusy(late);
      cut.abort();
      await assert.rejects(asking);
      engine.finish();
      assert.match(await long.rest(), /\[DONE\]/u);
      await delay(QUIET_MS);
      assert.equal(seller.generations(), generations);
      assert.equal(await late.balance(), funds);
      answered(await late.ask('again'));
      assert.equal(seller.generations(), generations + 1);
    }),
);

void test(
  'a seller with nothing configured answers one buyer of its paid offer and one of its free offer at once',
  OPTIONS,
  (t) =>
    hosted(t, async (host, newEngine) => {
      const engine = newEngine();
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        engine.completion,
        {
          config: (indexUrl, engineUrl) => {
            const offers = [
              [CLI_E2E_OFFERS.PAID, CLI_E2E_MODEL],
              [CLI_E2E_OFFERS.FREE, FREE_MODEL],
            ] as const;
            const [paid, free] = offers.map(([offer, model]) =>
              cliE2eSellerConfig(
                SOLANA_NETWORKS.MAINNET,
                indexUrl,
                engineUrl,
                offer,
                CLI_E2E_PRICES.LOW,
                { model },
              ),
            );
            return `${paid!}\n${free!.slice(free!.indexOf('[[offers]]'))}`;
          },
        },
      );
      const paying = await started(host, [seller]);
      const free = await started(host, [seller], (config) => {
        config.request.maxAtomic = '0';
        config.request.selection = {
          ...config.request.selection,
          modelId: FREE_MODEL,
        };
      });
      answered(await paying.ask('open'));
      engine.stall(true);
      const answers = [
        await stream(paying, 'paid', AbortSignal.timeout(READ_MS)),
        await stream(free, 'free', AbortSignal.timeout(READ_MS), {
          body: { model: FREE_MODEL },
        }),
      ];
      engine.finish();
      for (const answer of answers)
        assert.match(await answer.rest(), /\[DONE\]/u);
      assert.equal((await free.pool()).length, 0);
    }),
);
