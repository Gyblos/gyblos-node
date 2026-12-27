import assert from 'node:assert/strict';

import { CLI_E2E } from './cli-e2e-constants';
import { CLI_E2E_OFFERS, CLI_E2E_PRICES, cliE2eHost } from './cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from './cli-e2e-money';
import { paidReply } from './cli-e2e-seller-failures';
import { CLI_E2E_SLOW } from './cli-e2e-slow';
import { cliE2eUntil } from './cli-e2e-wait';
import { contractCompletion } from './fake-openai';
import { NATIVE_CAPABILITY } from './native-runtime';

const { landMs, finalMs, replyMs, charge } = CLI_E2E_SLOW;
const LONG_ANSWER_MS = 8_000;
export const SHARED_SELLER_CHAINS = {
  'a chain that is final at once': { landMs: 0, finalMs: 0 },
  'a slow chain': { landMs, finalMs },
} as const;

export async function sharedSeller(chain: { landMs: number; finalMs: number }) {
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
      question: async (text: string) => {
        const started = performance.now();
        const reply = await own.ask(text);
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

export const SHARED_SELLER_OPTIONS = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};
