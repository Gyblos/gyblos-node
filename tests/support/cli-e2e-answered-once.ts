import assert from 'node:assert/strict';

import { cliE2eApiKey } from './cli-e2e-ask';
import { cliE2eMoney } from './cli-e2e-money';
import { cliE2eStart } from './cli-e2e-process';
import { cliE2eSellerClose } from './cli-e2e-seller-channel';
import { paidReply } from './cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlowHost } from './cli-e2e-slow';
import { cliE2eUntil } from './cli-e2e-wait';

const { charge, deposit } = CLI_E2E_SLOW;

export async function answeredOnce(limitUsdc?: string) {
  const slow = await cliE2eSlowHost();
  if (limitUsdc)
    assert.equal(
      (await slow.buyer.run(['buyer', 'when-exhausted', 'continue', limitUsdc]))
        .code,
      0,
    );
  await slow.buyer.start();
  const first = await slow.buyer.ask('synthetic question');
  assert.equal(first.execution, 'paid', paidReply(slow.buyer, first));
  const [seller] = slow.paid;
  assert.ok(seller);
  return { ...slow, seller, prefix: seller.role.nodeId.slice(0, 8) };
}

export async function closeKilledOnceSettled(
  slow: Awaited<ReturnType<typeof answeredOnce>>,
) {
  const { buyer, prefix, deposits } = slow;
  await buyer.current().stop();
  const sends = deposits();
  const close = cliE2eStart(['buyer', 'channels', 'close', prefix, '--yes'], {
    cwd: buyer.home.root,
    env: buyer.env,
  });
  await cliE2eUntil(
    async () => deposits() > sends || undefined,
    () => close.finished()?.stderr,
    'the settlement of the seller',
  );
  await close.stop('SIGKILL');
}

export async function answersAfterSellerClose(
  caller: 'the buyer' | 'an API key',
  limitUsdc?: string,
) {
  const slow = await answeredOnce(limitUsdc);
  const { host, buyer, seller, funded, deposits } = slow;
  try {
    const key = await cliE2eApiKey(buyer, String(deposit));
    assert.equal((await seller.current().stop()).code, 0);
    const sends = deposits();
    await cliE2eSellerClose(seller.home.environment, host.chain.url).catch(
      () => undefined,
    );
    assert.equal(deposits() > sends, true);
    const closed = deposits();
    await seller.start();
    const from = caller === 'the buyer' ? buyer : key;
    const next = await from.ask('synthetic question after the close');
    assert.equal(next.execution, 'paid', paidReply(buyer, next));
    assert.equal(seller.generations(), 2);
    assert.equal(deposits(), closed + 1);
    const money = await cliE2eMoney(host, buyer);
    assert.equal(money.wallet + money.held + charge, funded);
    const used = await key.listed();
    assert.equal(used?.reservedAtomic, '0');
    assert.equal(
      used?.spentAtomic,
      caller === 'the buyer' ? '0' : String(charge),
    );
    assert.deepEqual(host.chain.errors(), []);
    assert.deepEqual(host.chain.failures(), []);
  } finally {
    await host.close();
  }
}
