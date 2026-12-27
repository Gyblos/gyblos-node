import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import {
  mintPromo,
  PROMO_HALF_CHARGE,
  PROMO_LISTED_CHARGE,
  redeemedPromos,
  roomyPrices,
  savePromo,
} from '../support/cli-e2e-promo';
import { contractCompletion, type Completion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

type Host = Awaited<ReturnType<typeof cliE2eHost>>;
type Buyer = Awaited<ReturnType<Host['buyer']>>;
type Reply = Awaited<ReturnType<Buyer['ask']>>;

const ONE_CHANNEL_ATOMIC = 1_000_000n;
const ANSWER_MS = 2500;
const PAUSE_MS = 1500;
const ROUNDS = 3;

const slowAnswer: Completion = (response) =>
  void setTimeout(() => contractCompletion('ok')(response), ANSWER_MS);

const outcome = (reply: Reply) =>
  reply.execution === 'paid'
    ? reply.payment?.approvedAtomic
    : `${reply.status} ${reply.error} neverSent=${reply.neverSent}`;

async function withHost(body: (host: Host) => Promise<void>) {
  const host = await cliE2eHost();
  try {
    await body(host);
    assert.deepEqual(host.chain.errors(), []);
    assert.equal(host.externalBlocked(), false);
  } finally {
    await host.close();
  }
}

for (const code of [false, true]) {
  const saved = code ? 'a saved 50% code' : 'no code';

  void test(
    `on_busy = "wait", ${saved}: two questions at once to one seller are both answered`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    () =>
      withHost(async (host) => {
        const seller = await host.seller(
          CLI_E2E_OFFERS.PAID,
          CLI_E2E_PRICES.HIGH,
          undefined,
          slowAnswer,
        );
        const half = await mintPromo(seller, 5000, 7);
        const buyer = await host.buyer([seller], (config) => {
          roomyPrices(config);
          config.routing = parseBuyerRoutingPolicy({
            onBusy: 'wait',
            queueWaitMs: 30_000,
          });
        });
        if (code) await savePromo(buyer, half);
        const charge = code ? PROMO_HALF_CHARGE : PROMO_LISTED_CHARGE;

        await buyer.start();
        assert.equal(outcome(await buyer.ask('opens the channel')), charge);
        const both = await Promise.all([buyer.ask('one'), buyer.ask('two')]);
        assert.deepEqual(both.map(outcome), [charge, charge]);
        assert.equal(seller.generations(), 3);
        assert.equal((await buyer.current().stop()).code, 0);
      }),
  );

  void test(
    `empty wallet, open channel with seller B, ${saved} for seller A: every question is answered by B`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    () =>
      withHost(async (host) => {
        const a = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
        const b = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
        const half = await mintPromo(a, 5000, 7);
        const buyer = await host.buyer(
          [a, b],
          (config) => {
            roomyPrices(config);
            config.session = {
              ...config.session!,
              depositAtomic: String(ONE_CHANNEL_ATOMIC),
            };
          },
          { usdcAtomic: ONE_CHANNEL_ATOMIC },
        );

        await buyer.start(['--seller', b.role.nodeId]);
        assert.equal(outcome(await buyer.ask('open B')), PROMO_LISTED_CHARGE);
        assert.equal((await buyer.current().stop()).code, 0);
        if (code) await savePromo(buyer, half);

        await buyer.start();
        const answers = [outcome(await buyer.ask('both sellers known'))];
        for (let round = 0; round < ROUNDS; round++) {
          const seller = b.current().child;
          seller.kill('SIGSTOP');
          try {
            const reply = buyer.ask(`round ${round}`);
            await delay(PAUSE_MS);
            seller.kill('SIGCONT');
            answers.push(outcome(await reply));
          } finally {
            seller.kill('SIGCONT');
          }
        }
        assert.deepEqual(
          answers,
          Array<string>(ROUNDS + 1).fill(PROMO_LISTED_CHARGE),
        );
        assert.equal(a.generations(), 0);
        assert.equal(b.generations(), ROUNDS + 2);
        assert.deepEqual(await redeemedPromos(a), [[5000, code ? 1 : 0]]);
        assert.equal((await buyer.pool()).length, 1);
        assert.equal((await buyer.current().stop()).code, 0);
      }),
  );
}
