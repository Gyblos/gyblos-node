import assert from 'node:assert/strict';

import { cliE2eApiKey } from './cli-e2e-ask';
import { CLI_E2E } from './cli-e2e-constants';
import { CLI_E2E_OFFERS, cliE2eHost, type CliE2ePrice } from './cli-e2e-host';
import { paidReply } from './cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlow } from './cli-e2e-slow';
import { NATIVE_CAPABILITY } from './native-runtime';

const { deposit } = CLI_E2E_SLOW;
export const HOUR_MS = 3_600_000;
export const OPTIONS = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};

export async function keyRig(price: CliE2ePrice) {
  const host = await cliE2eHost();
  const seller = await host.seller(CLI_E2E_OFFERS.PAID, price);
  const buyer = await host.buyer([seller], (config) => {
    config.request.maxAtomic = '9000';
    config.request.priceCeilings = {
      inputAtomicPerMtok: '200000000',
      outputAtomicPerMtok: '400000000',
    };
    config.session = { ...config.session!, lifetimeMs: HOUR_MS };
  });
  const funded = await buyer.balance();
  cliE2eSlow(host);
  await buyer.start();
  const key = await cliE2eApiKey(buyer, String(deposit));
  let asked = 0;
  const paid = async (from: Pick<typeof key, 'ask'>) => {
    const reply = await from.ask(`synthetic question ${++asked}`);
    assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
    return BigInt(reply.payment?.cumulativeAtomic ?? '0');
  };
  const state = async () => (await buyer.pool())[0]?.stored?.snapshot.state;
  return { host, seller, buyer, funded, key, paid, state };
}
