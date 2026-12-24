import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import { CHAT_ROOMY_CEILINGS } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2ePrice,
} from '../support/cli-e2e-host';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const FUNDED = 10_000_000n;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const HOLD_MS = 20_000;
const CLOSES_IDLE = BigInt(BATCH_SESSION_DEFAULTS.minSettlementAtomic);

async function paidBuyer(price: CliE2ePrice = CLI_E2E_PRICES.LOW) {
  const host = await cliE2eHost();
  const seller = await host.seller(CLI_E2E_OFFERS.PAID, price);
  const buyer = await host.buyer(
    [seller],
    (config) => {
      config.request.maxAtomic = '1000000';
      config.request.priceCeilings = CHAT_ROOMY_CEILINGS;
    },
    { usdcAtomic: FUNDED },
  );
  await buyer.start();
  const counted = async () => {
    const run = await buyer.run(['buyer', 'quickstart', '--json']);
    assert.equal(run.code, 0, run.stderr || run.stdout);
    const { data } = JSON.parse(run.stdout) as {
      data: {
        balance: { usdcAtomic: string };
        openChannelsAtomic: string | null;
      };
    };
    return (
      BigInt(data.balance.usdcAtomic) + BigInt(data.openChannelsAtomic ?? '0')
    );
  };
  const row = async () => {
    const run = await buyer.run(['buyer', 'channels', '--json']);
    const { data } = JSON.parse(run.stdout) as {
      data: {
        channels: {
          state: string;
          depositPending: boolean;
          refundSettled: boolean;
        }[];
      };
    };
    return data.channels[0];
  };
  const once = async (when: string) => {
    const total = await counted();
    assert.ok(
      total <= FUNDED,
      `${when}: quickstart counts ${total}, the buyer only has ${FUNDED}`,
    );
    const { stdout } = await buyer.run(['buyer', 'quickstart']);
    assert.equal(/Open channels: (.*)/.exec(stdout)?.[1], undefined, when);
  };
  return { host, seller, buyer, row, once };
}
const options = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.hostMs,
};

void test(
  'buyer quickstart counts a deposit once while its channel opens',
  options,
  async () => {
    const { host, buyer, row, once } = await paidBuyer();
    try {
      host.chain.landAfter(HOLD_MS);
      const asked = buyer.ask('synthetic question that opens the channel');
      await cliE2eUntil(
        async () => (await row())?.depositPending || undefined,
        () => buyer.current().finished()?.stderr,
        'the pending deposit',
      );
      assert.equal(await buyer.balance(), FUNDED);
      try {
        await once('deposit not on chain yet');
      } finally {
        await asked;
      }
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer quickstart counts a refund once while its close becomes final',
  options,
  async () => {
    const { host, seller, buyer, row, once } = await paidBuyer();
    try {
      await buyer.ask('synthetic question that opens the channel');
      await buyer.current().stop();
      host.chain.finalAfter(HOLD_MS);
      const closing = buyer.run([
        'buyer',
        'channels',
        'close',
        seller.role.nodeId.slice(0, 8),
        '--yes',
      ]);
      await cliE2eUntil(
        async () => (await row())?.refundSettled || undefined,
        () => undefined,
        'the refund in the wallet',
      );
      try {
        await once('refund already in the wallet');
      } finally {
        await closing;
      }
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer quickstart counts a refund once when the seller settled while the buyer was off',
  options,
  async () => {
    const { host, buyer, once } = await paidBuyer();
    try {
      await buyer.ask('synthetic question that opens the channel');
      await buyer.current().stop();
      const left = await buyer.balance();
      await host.advance(25 * HOUR);
      await cliE2eUntil(
        async () => (await buyer.balance()) > left || undefined,
        () => undefined,
        'the refund sent by the seller',
      );
      await once('buyer off, refund already in the wallet');
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer quickstart counts a refund once when the seller closed an idle channel while the buyer was off',
  options,
  async () => {
    const { host, buyer, row, once } = await paidBuyer(CLI_E2E_PRICES.HIGH);
    try {
      let used = 0n;
      for (let asked = 0; asked < 20 && used < CLOSES_IDLE; asked++) {
        const answer = await buyer.ask(`synthetic question ${asked}`);
        used = BigInt(answer.payment?.cumulativeAtomic ?? used);
      }
      assert.ok(used >= CLOSES_IDLE);
      await buyer.current().stop();
      const left = await buyer.balance();
      await host.advance(11 * MINUTE);
      await cliE2eUntil(
        async () => (await buyer.balance()) > left || undefined,
        () => undefined,
        'the refund sent by the seller',
      );
      assert.equal((await row())?.state, BUYER_CHANNEL_STATES.OPEN);
      await once('idle channel already closed by the seller');
    } finally {
      await host.close();
    }
  },
);
