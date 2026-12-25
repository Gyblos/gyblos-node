import assert from 'node:assert/strict';

import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { cliE2eApiKey } from './cli-e2e-ask';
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
const { charge, deposit } = CLI_E2E_SLOW;

export const CHANNEL_REQUESTS_OPTIONS = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};

export async function answersPastTheRequestLimit(
  caller: 'the buyer' | 'an API key',
  { sellerCloses = false, buyerCountsMore = false } = {},
) {
  const slow = await cliE2eSlowHost(1, undefined, {
    [CLI_E2E_ENV.channelRequests]: String(REQUESTS),
    ...(sellerCloses && {
      [CLI_E2E_ENV.pollMs]: String(SELLER_CLOSES_FIRST_MS),
    }),
  });
  const { host, buyer, paid, funded, deposits } = slow;
  if (buyerCountsMore) delete buyer.env[CLI_E2E_ENV.channelRequests];
  try {
    await buyer.start();
    const key = await cliE2eApiKey(buyer, String(deposit));
    const from = caller === 'the buyer' ? buyer : key;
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

export async function answersAfterTheSellerStopsWhileClosing() {
  const { host, buyer, paid, funded } = await cliE2eSlowHost(1, undefined, {
    [CLI_E2E_ENV.channelRequests]: String(REQUESTS),
  });
  delete buyer.env[CLI_E2E_ENV.channelRequests];
  const seller = paid[0]!;
  try {
    await buyer.start();
    const key = await cliE2eApiKey(buyer, String(deposit));
    const ask = async (index: number) => {
      const reply = await key.ask(`synthetic question ${index}`);
      assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
    };
    for (let index = 1; index <= REQUESTS; index++) await ask(index);
    const closing = cliE2eSendGate();
    host.chain.beforeSend(closing.hook);
    const cut = key.ask('synthetic question that meets the close');
    await closing.arrived;
    await seller.current().stop('SIGKILL');
    closing.release();
    const refused = await cut;
    assert.equal(refused.error, SESSION_CODES.LIMIT, paidReply(buyer, refused));
    await seller.start();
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
