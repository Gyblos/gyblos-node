import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { cliE2eApiKey, cliE2eQuestions } from './cli-e2e-ask';
import { cliE2eSendGate } from './cli-e2e-clock';
import { CLI_E2E, CLI_E2E_ENV } from './cli-e2e-constants';
import { cliE2eMoney } from './cli-e2e-money';
import { paidReply } from './cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlowHost } from './cli-e2e-slow';
import { cliE2eUntil } from './cli-e2e-wait';
import { NATIVE_CAPABILITY } from './native-runtime';

const REQUESTS = 3;
const AT_ONCE = 4;
const SELLER_CLOSES_FIRST_MS = CLI_E2E.pollMs;
const CHANNEL_CHANGE_MS = 120_000;
const { charge, deposit } = CLI_E2E_SLOW;

export const CHANNEL_REQUESTS_OPTIONS = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};

export async function answersPastTheRequestLimit(
  caller: 'the buyer' | 'an API key',
  {
    sellerCloses = false,
    buyerCountsMore = false,
    finalMs = Number(CLI_E2E_SLOW.finalMs),
  } = {},
) {
  const slow = await cliE2eSlowHost(1, undefined, {
    [CLI_E2E_ENV.channelRequests]: String(REQUESTS),
    ...(sellerCloses && {
      [CLI_E2E_ENV.pollMs]: String(SELLER_CLOSES_FIRST_MS),
    }),
  });
  const { host, buyer, paid, funded, deposits } = slow;
  host.chain.finalAfter(finalMs);
  if (buyerCountsMore) delete buyer.env[CLI_E2E_ENV.channelRequests];
  try {
    await buyer.start();
    const key = await cliE2eApiKey(buyer, String(deposit), CHANNEL_CHANGE_MS);
    const from =
      caller === 'the buyer' ? cliE2eQuestions(buyer, CHANNEL_CHANGE_MS) : key;
    const ask = async (index: number) => {
      const reply = await from.ask(`synthetic question ${index}`);
      assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
    };
    for (let index = 1; index < REQUESTS; index++) await ask(index);
    assert.equal(deposits(), 1);
    await Promise.all(
      Array.from({ length: AT_ONCE }, (_, index) => ask(REQUESTS + index)),
    );
    const asked = REQUESTS - 1 + AT_ONCE;
    assert.equal(paid[0]?.generations(), asked);
    assert.ok(deposits() >= 3);
    const charged = BigInt(asked) * charge;
    const used = await key.listed();
    assert.equal(used?.reservedAtomic, '0');
    assert.equal(
      used?.spentAtomic,
      caller === 'the buyer' ? '0' : String(charged),
    );
    await cliE2eUntil(
      async () => {
        const { wallet, held } = await cliE2eMoney(host, buyer);
        assert.equal(held, 0n);
        assert.equal(wallet + charged, funded);
        return true;
      },
      () => undefined,
      'the two full channels pay their seller exactly what was charged',
    );
    assert.deepEqual(host.chain.errors(), []);
    assert.deepEqual(host.chain.failures(), []);
  } finally {
    await host.close();
  }
}

export function testStopWhileClosing(stopped: 'the seller' | 'the buyer') {
  void test(
    `an API key is answered on a new channel after ${stopped} stopped while a full one was closing`,
    CHANNEL_REQUESTS_OPTIONS,
    () => answersAfterAStopWhileClosing(stopped),
  );
}

async function answersAfterAStopWhileClosing(
  stopped: 'the seller' | 'the buyer',
) {
  const { host, buyer, paid, funded } = await cliE2eSlowHost(1, undefined, {
    [CLI_E2E_ENV.channelRequests]: String(REQUESTS),
  });
  delete buyer.env[CLI_E2E_ENV.channelRequests];
  const seller = paid[0]!;
  try {
    await buyer.start();
    const key = await cliE2eApiKey(buyer, String(deposit), CHANNEL_CHANGE_MS);
    const ask = async (index: number) => {
      const reply = await key.ask(`synthetic question ${index}`);
      assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
    };
    for (let index = 1; index <= REQUESTS; index++) await ask(index);
    const closing = cliE2eSendGate();
    host.chain.beforeSend(closing.hook);
    const cut = key.ask('synthetic question that meets the close');
    const refused = cut.catch((error: unknown) => error);
    await closing.arrived;
    const side = stopped === 'the seller' ? seller : buyer;
    await side.current().stop('SIGKILL');
    closing.release();
    if (stopped === 'the seller') {
      const reply = await cut;
      assert.equal(
        reply.error,
        SESSION_CODES.REQUEST_DECLINED,
        paidReply(buyer, reply),
      );
      await seller.start();
    } else {
      assert.ok((await refused) instanceof Error);
      await buyer.start();
      await cliE2eUntil(
        async () => (await key.listed())?.reservedAtomic === '0' || undefined,
        () => buyer.current().stderr() || undefined,
        'the buyer reads that the cut question was not charged',
      );
    }
    await ask(REQUESTS + 1);
    await ask(REQUESTS + 2);
    const asked = REQUESTS + 2;
    assert.equal(seller.generations(), asked);
    const used = await key.listed();
    assert.equal(used?.reservedAtomic, '0');
    assert.equal(used?.spentAtomic, String(BigInt(asked) * charge));
    const { wallet, held } = await cliE2eMoney(host, buyer);
    assert.equal(wallet + held + BigInt(REQUESTS) * charge, funded);
    assert.deepEqual(host.chain.errors(), []);
  } finally {
    await host.close();
  }
}
