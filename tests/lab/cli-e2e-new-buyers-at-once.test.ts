import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW } from '../support/cli-e2e-slow';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { landMs, finalMs, replyMs, charge } = CLI_E2E_SLOW;
const LONG_ANSWER_MS = 8_000;
const LONGER_THAN_OPENING_MS = 30_000;
const MINUTE_ANSWER_MS = 60_000;
const PATIENT_MS = 150_000;
const CHAINS = {
  'a chain that is final at once': { landMs: 0, finalMs: 0 },
  'a slow chain': { landMs, finalMs },
} as const;

async function sharedSeller(chain: { landMs: number; finalMs: number }) {
  const host = await cliE2eHost();
  let answerMs = 0;
  const seller = await host.seller(
    CLI_E2E_OFFERS.PAID,
    CLI_E2E_PRICES.LOW,
    undefined,
    (response) =>
      void setTimeout(() => contractCompletion('ok')(response), answerMs),
  );
  const buyer = async () => {
    const own = await host.buyer([seller]);
    const funded = await own.balance();
    await own.start();
    let asked = 0n;
    return {
      ...own,
      question: async (text: string, waitMs?: number) => {
        const started = performance.now();
        const reply = await own.ask(text, undefined, undefined, waitMs);
        console.log(
          `${text}: ${Math.round(performance.now() - started)} ms, ${reply.status}`,
        );
        assert.equal(reply.execution, 'paid', paidReply(own, reply));
        asked++;
        assert.equal(reply.payment?.cumulativeAtomic, String(asked * charge));
      },
      exact: async () =>
        assertCliE2eMoney(await cliE2eMoney(host, own), {
          funded,
          charged: asked * charge,
        }),
    };
  };
  return {
    host,
    seller,
    buyer,
    slow: () => {
      host.chain.landAfter(chain.landMs);
      host.chain.finalAfter(chain.finalMs);
      host.chain.replyAfter(replyMs);
    },
    longAnswer: async (ask: () => Promise<void>, lastsMs = LONG_ANSWER_MS) => {
      const before = seller.generations();
      answerMs = lastsMs;
      const answering = ask();
      await cliE2eUntil(
        async () => seller.generations() > before || undefined,
        () => undefined,
        'the long answer has started',
      );
      answerMs = 0;
      return { answering };
    },
  };
}

const options = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};
for (const [chain, times] of Object.entries(CHAINS)) {
  void test(
    `two new buyers that ask one seller at the same moment are both answered, on ${chain}`,
    options,
    async () => {
      const f = await sharedSeller(times);
      try {
        const buyers = [await f.buyer(), await f.buyer()];
        const before = f.host.chain.sent().length;
        f.slow();
        await Promise.all(
          buyers.map((buyer, index) =>
            buyer.question(`first question of buyer ${index}`),
          ),
        );
        for (const [index, buyer] of buyers.entries())
          await buyer.question(`second question of buyer ${index}`);
        assert.equal(f.host.chain.sent().length - before, buyers.length);
        assert.equal(f.seller.generations(), 2 * buyers.length);
        for (const buyer of buyers) await buyer.exact();
      } finally {
        await f.host.close();
      }
    },
  );

  void test(
    `a new buyer is answered when the seller starts a long answer for another buyer while it is about to send its deposit, on ${chain}`,
    options,
    async () => {
      const f = await sharedSeller(times);
      try {
        const [known, late] = [await f.buyer(), await f.buyer()];
        await known.question('first question of the known buyer');
        const before = f.host.chain.sent().length;
        f.slow();
        const asking = late.question('first question of the new buyer');
        await cliE2eUntil(
          async () => (await late.pool()).length > 0 || undefined,
          () => undefined,
          'the new buyer is opening its channel',
        );
        const { answering } = await f.longAnswer(() =>
          known.question('long question of the known buyer'),
        );
        await Promise.all([answering, asking]);
        await late.question('second question of the new buyer');
        assert.equal(f.host.chain.sent().length - before, 1);
        assert.equal(f.seller.generations(), 4);
        await known.exact();
        await late.exact();
      } finally {
        await f.host.close();
      }
    },
  );
}

void test(
  'a new buyer whose deposit lands during a longer answer for another buyer waits for its turn and is answered, on a slow chain',
  options,
  async () => {
    const f = await sharedSeller(CHAINS['a slow chain']);
    try {
      const [known, late] = [await f.buyer(), await f.buyer()];
      await known.question('first question of the known buyer');
      const before = f.host.chain.sent().length;
      f.slow();
      let answered = false;
      const asking = late
        .question('first question of the new buyer')
        .then(() => (answered = true));
      await cliE2eUntil(
        async () => f.host.chain.sent().length > before || undefined,
        () => undefined,
        'the deposit of the new buyer is sent',
      );
      const { answering } = await f.longAnswer(
        () => known.question('long question of the known buyer'),
        LONGER_THAN_OPENING_MS,
      );
      await answering;
      assert.equal(answered, false);
      await asking;
      await late.question('second question of the new buyer');
      assert.equal(f.host.chain.sent().length - before, 1);
      assert.equal(f.seller.generations(), 4);
      await known.exact();
      await late.exact();
    } finally {
      await f.host.close();
    }
  },
);

void test(
  'a new buyer whose deposit lands during a 60-second answer for another buyer is answered on its first try, on one deposit, on a slow chain',
  options,
  async () => {
    const f = await sharedSeller(CHAINS['a slow chain']);
    try {
      const [known, late] = [await f.buyer(), await f.buyer()];
      f.slow();
      await known.question('first question of the known buyer');
      const before = f.host.chain.sent().length;
      const asking = late.question(
        'first question of the new buyer',
        PATIENT_MS,
      );
      asking.catch(() => undefined);
      await cliE2eUntil(
        async () => f.host.chain.sent().length > before || undefined,
        () => undefined,
        'the deposit of the new buyer is sent',
      );
      const { answering } = await f.longAnswer(
        () => known.question('long question of the known buyer', PATIENT_MS),
        MINUTE_ANSWER_MS,
      );
      await Promise.all([asking, answering]);
      await late.question('second question of the new buyer');
      assert.equal(f.host.chain.sent().length - before, 1);
      assert.equal(f.seller.generations(), 4);
      await known.exact();
      await late.exact();
    } finally {
      await f.host.close();
    }
  },
);
