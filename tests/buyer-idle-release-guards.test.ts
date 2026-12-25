import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkFreeingLimits,
  observeIdle,
} from '@gyblos/node/idle-deposit-release';
import type { BatchPoolEntry } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_STATES,
  UnsentChannelCountError,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

const DEPOSIT = '1000000';

function entry(sellerNodeId: string, deposit = DEPOSIT): BatchPoolEntry {
  const terms = {
    buyer: 'synthetic-buyer',
    buyerNodeId: 'synthetic-buyer-node',
    owner: 'synthetic-owner',
    sellerNodeId,
    network: 'synthetic-network',
    mint: 'synthetic-mint',
    payTo: 'synthetic-pay-to',
    feePayer: 'synthetic-fee-payer',
    authorizer: 'synthetic-authorizer',
    treasury: 'synthetic-treasury',
    protocolFeeBps: 0,
    depositAtomic: deposit,
    expiresAt: 1_000_000_000,
    withdrawDelaySeconds: 900,
  };
  return {
    terms,
    legacy: false,
    ready: true,
    requestId: null,
    uncertain: false,
    refundedAtomic: '0',
    stored: {
      terms,
      snapshot: {
        channelId: `channel-${sellerNodeId}`,
        state: SESSION_STATES.OPEN,
        expiresAt: 1_000_000_000,
        cumulativeAtomic: '0',
        reservedAtomic: '0',
      },
      pending: false,
      recoverable: false,
      lastActivity: 0,
    },
  };
}

void test('a new seller at the channel limit is refused before any channel is freed', async () => {
  await assert.rejects(
    checkFreeingLimits(
      {
        maxChannels: 2,
        renewalBudgetAtomic: undefined,
        depositAtomic: DEPOSIT,
      },
      {
        list: async () => [entry('seller-a'), entry('seller-b')],
        budget: async () => ({
          committedAtomic: '2000000',
          availableAtomic: null,
        }),
      },
      [entry('seller-a')],
      'opening-seller',
    ),
    UnsentChannelCountError,
  );
});

void test('channels are freed only when the new channel fits the continue limit once they close', async () => {
  const freed = [entry('seller-a', '200000')];
  await assert.rejects(
    checkFreeingLimits(
      {
        maxChannels: 9,
        renewalBudgetAtomic: '1000000',
        depositAtomic: DEPOSIT,
      },
      {
        list: async () => freed,
        budget: async () => ({
          committedAtomic: '1000000',
          availableAtomic: '1000000',
        }),
      },
      freed,
      'opening-seller',
    ),
    UnsentChannelLimitError,
  );
  await checkFreeingLimits(
    { maxChannels: 9, renewalBudgetAtomic: '2000000', depositAtomic: DEPOSIT },
    {
      list: async () => freed,
      budget: async () => ({
        committedAtomic: '1000000',
        availableAtomic: '1000000',
      }),
    },
    freed,
    'opening-seller',
  );
});

void test('a channel the seller already settled is resolved inside the seller touch and reported as settled', async () => {
  const order: string[] = [];
  let inTouch = false;
  const settled = await observeIdle(
    {
      touch: async (sellerNodeId, work) => {
        order.push(`touch:${sellerNodeId}`);
        inTouch = true;
        try {
          return await work();
        } finally {
          inTouch = false;
        }
      },
      observe: async () => ({ refundedAtomic: '999000' }),
      resolve: async (candidate) => {
        order.push(`resolve:${candidate.terms.sellerNodeId}:${inTouch}`);
        return true;
      },
    },
    entry('seller-a'),
  );
  assert.equal(settled, true);
  assert.deepEqual(order, ['touch:seller-a', 'resolve:seller-a:true']);
});

void test('a channel the seller has not settled is not resolved', async () => {
  const resolved: string[] = [];
  const settled = await observeIdle(
    {
      touch: (_sellerNodeId, work) => work(),
      observe: async () => undefined,
      resolve: async (candidate) => {
        resolved.push(candidate.terms.sellerNodeId);
        return true;
      },
    },
    entry('seller-a'),
  );
  assert.equal(settled, false);
  assert.deepEqual(resolved, []);
});

void test('freeing a recharged channel counts all it still holds', async () => {
  const idle = entry('seller-a');
  assert.ok(idle.stored);
  idle.stored.recharged = {
    depositAtomic: '1500000',
    committedAtomic: '1500000',
  };
  const check = (committedAtomic: string) =>
    checkFreeingLimits(
      {
        maxChannels: 5,
        renewalBudgetAtomic: '2000000',
        depositAtomic: DEPOSIT,
      },
      {
        list: async () => [idle],
        budget: async () => ({ committedAtomic, availableAtomic: null }),
      },
      [idle],
      'opening-seller',
    );
  await check('2500000');
  await assert.rejects(check('2500001'), UnsentChannelLimitError);
});
