import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';

import { batchSellerPathsIn } from '@gyblos/config/home-payments';
import { usdcToAtomic } from '@gyblos/node/node-config-price';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { cliE2eSendSignal } from './cli-e2e-clock';
import { sellerChoice } from './cli-e2e-cut-answer';
import { cliE2eEarlierRecord } from './cli-e2e-earlier';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from './cli-e2e-host';
import { paidReply } from './cli-e2e-seller-failures';
import { cliE2eSlow } from './cli-e2e-slow';

export const ONE_USDC = '1000000';
export const READY_MS = 5_000;
type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;
type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;
const atomic = (usd: string) => usdcToAtomic(usd).toString();

export async function slowChain(cli = false) {
  const host = await cliE2eHost();
  const first = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
  const second = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
  const buyer = await host.buyer(
    [first, second],
    (config) => {
      config.request.maxAtomic = ONE_USDC;
      if (!cli)
        config.request.priceCeilings = {
          inputAtomicPerMtok: atomic(CLI_E2E_PRICES.LOW.input),
          outputAtomicPerMtok: atomic(CLI_E2E_PRICES.LOW.output),
        };
      config.session = { ...config.session!, depositAtomic: ONE_USDC };
    },
    cli ? {} : { desktopChosenPrices: true },
  );
  cliE2eSlow(host);
  const before = host.chain.sent().length;
  const deposits = () => host.chain.sent().length - before;
  const flags = cli ? ['--seller', first.role.nodeId, '--prepare'] : [];
  await buyer.start(flags).catch(async (error: unknown) => {
    await host.close();
    throw error;
  });
  return { host, first, second, buyer, deposits };
}

export async function inspector(buyer: Buyer) {
  const headers = {
    authorization: `Bearer ${await buyer.token()}`,
    'content-type': 'application/json',
  };
  const status: unknown = await (
    await fetch(buyer.url + BUYER_API.STATUS_PATH, { headers })
  ).json();
  assert.ok(
    typeof status === 'object' &&
      status !== null &&
      'policyId' in status &&
      typeof status.policyId === 'string',
  );
  const policyId = status.policyId;
  return async (seller: Seller) => {
    const response = await fetch(
      buyer.url + BUYER_API.CHANNEL_ELIGIBILITY_PATH,
      {
        method: 'POST',
        headers: {
          ...headers,
          'if-match': `"${policyId}"`,
          [BUYER_API.CHANNEL_PICKER_HEADER]: BUYER_API.CHANNEL_PICKER_VALUE,
        },
        body: JSON.stringify(sellerChoice(seller)),
      },
    );
    const body: unknown = await response.json();
    return { status: response.status, body };
  };
}

export function usable(answer: { status: number; body: unknown }) {
  assert.equal(answer.status, 200, JSON.stringify(answer));
  assert.ok(typeof answer.body === 'object' && answer.body !== null);
  assert.ok('blocker' in answer.body, JSON.stringify(answer));
  assert.equal(answer.body.blocker, null, JSON.stringify(answer));
}

export async function paysAfterEarlierRecord(keepsRequest: boolean) {
  const { host, first, second, buyer, deposits } = await slowChain();
  try {
    const refused = cliE2eSendSignal();
    host.chain.beforeSend(async () => {
      refused.arrive();
      throw new Error('synthetic refusal before sending');
    });
    await buyer.prepare(sellerChoice(first));
    await refused.arrived;
    await buyer.current().stop('SIGKILL');
    const channelId = await cliE2eEarlierRecord(
      buyer.home.environment,
      first.role.nodeId,
      keepsRequest,
    );
    await first.current().stop();
    const received = batchSellerPathsIn(first.home.environment);
    await rm(received.directory, { recursive: true });
    host.chain.beforeSend(async () => undefined);
    host.chain.vm.expire();

    await first.start();
    await buyer.start();
    for (const seller of [second, first]) {
      const reply = await buyer.ask('synthetic question', sellerChoice(seller));
      assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
    }
    assert.equal(deposits(), 2);
    for (const left of await buyer.pool()) {
      assert.equal(left.uncertain, false);
      assert.equal(left.stored?.snapshot.state, SESSION_STATES.OPEN);
      assert.notEqual(left.stored.snapshot.channelId, channelId);
    }
  } finally {
    await host.close();
  }
}
