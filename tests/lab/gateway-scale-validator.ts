import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { UPTO_CHANNEL_ACCOUNT, UPTO_PROGRAM } from 'x402-upto-metered';

import { settlementShares } from '@gyblos/protocol/payment-binding';

import { day } from '../support/analytics-market';
import {
  merchantFlow,
  merchantOnChannel,
  type MerchantFlowOptions,
} from '../support/gateway-merchant-flow';
import type { MerchantChannel } from '../support/gateway-merchant-runtime';

const mode = process.env.GYBLOS_LAB_SCALE_VALIDATOR;
const validator =
  mode === '1' && process.env.GYBLOS_LAB_TOKEN
    ? (await import('./channel-validator')).validatorChannel
    : undefined;

async function local(t: TestContext, opts: MerchantFlowOptions) {
  assert.ok(validator, 'GYBLOS_LAB_TOKEN is required for local validator mode');
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const nodeId = () => randomBytes(32).toString('hex');
  const rpc = await validator(t, nodeId(), nodeId(), false, 1, {
    cold: true,
    timeoutMs: 360_000,
  });
  await rpc.buyer.dispose();
  await rpc.seller().dispose();
  const { terms, balance, buyerOptions, sellerOptions } = rpc;
  const operations: string[] = [];
  const channel: MerchantChannel = {
    terms,
    now: buyerOptions.now,
    buyerOptions,
    availableBalance: async () => String(await balance(terms.buyer)),
    observeAt: (_, id) => rpc.observe(id),
    sellerOptions: {
      ...sellerOptions,
      facilitator: async (...args) => {
        const delegate = await sellerOptions.facilitator(...args);
        return {
          ...delegate,
          settle(payment, requirements) {
            operations.push(String(payment.payload.type));
            return delegate.settle(payment, requirements);
          },
        };
      },
    },
  };
  const balances = async () =>
    Promise.all(
      [
        terms.buyer,
        terms.payTo,
        terms.treasury,
        UPTO_PROGRAM.treasuryOwners.mainnet,
      ].map(balance),
    );
  const funded = 2_000_000n;
  const deposit = BigInt(terms.depositAtomic);
  assert.deepEqual(await balances(), [funded, 0n, 0n, 0n]);
  const flow = await merchantOnChannel(cleanup, channel, opts);
  return {
    flow,
    next: () => delay(1, undefined, { signal: t.signal }),
    awaitReview: () => delay(60_000, undefined, { signal: t.signal }),
    async verifyOpen(id: string) {
      assert.deepEqual(operations, ['deposit']);
      const open = await rpc.state(id);
      assert.equal(open?.status, UPTO_CHANNEL_ACCOUNT.statuses.OPEN);
      assert.equal(open.depositAtomic, terms.depositAtomic);
      assert.deepEqual(await balances(), [funded - deposit, 0n, 0n, 0n]);
    },
    async verifyClose(id: string, charged: bigint, refunded: bigint) {
      assert.deepEqual(operations, ['deposit', 'refund']);
      const state = await rpc.state(id);
      assert.equal(state?.status, UPTO_CHANNEL_ACCOUNT.statuses.DISTRIBUTED);
      assert.equal(state.settledAtomic, String(charged));
      assert.equal(charged + refunded, deposit);
      const shares = settlementShares(String(charged), terms.protocolFeeBps);
      const seller = BigInt(shares.sellerAtomic);
      const fee = BigInt(shares.feeAtomic);
      const dust = charged - seller - fee;
      const buyer = funded - deposit + refunded;
      assert.deepEqual(await balances(), [buyer, seller, fee, dust]);
      t.diagnostic(
        'Local validator atomic balances: buyer ' +
          buyer +
          ', seller ' +
          seller +
          ', fee ' +
          fee +
          ', program ' +
          dust +
          ', refund ' +
          refunded,
      );
    },
    async report(verify: () => Promise<void>) {
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      try {
        await verify();
      } finally {
        t.mock.timers.reset();
      }
    },
  };
}

export async function scaleMerchant(t: TestContext, opts: MerchantFlowOptions) {
  if (mode === '1') return local(t, opts);
  assert.ok(
    mode === undefined || mode === '0',
    'GYBLOS_LAB_SCALE_VALIDATOR must be 0 or 1',
  );
  t.mock.timers.enable({
    apis: ['Date'],
    now: Math.floor(Date.now() / day) * day + day - 6000,
  });
  const flow = await merchantFlow(t, opts);
  t.after(() => assert.rejects(access(flow.rig.root), { code: 'ENOENT' }));
  return {
    flow,
    next: async () => t.mock.timers.tick(1000),
    awaitReview: async () => t.mock.timers.tick(120_000),
    verifyOpen: async () => assert.deepEqual(flow.rig.calls, ['deposit']),
    verifyClose: async () =>
      assert.deepEqual(flow.rig.calls, ['deposit', 'refund']),
    report: (verify: () => Promise<void>) => verify(),
  };
}
