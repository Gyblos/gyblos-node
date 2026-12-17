import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkFreeingLimits,
  closeIdleCandidate,
} from '@gyblos/node/buyer-pool-release';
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
          availableAtomic: '0',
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

void test('a channel the seller already settled is counted at zero and is not closed again', async () => {
  const closed: string[] = [];
  const resolved: string[] = [];
  const freed = await closeIdleCandidate(
    {
      touch: (_sellerNodeId, work) => work(),
      observe: async () => ({
        chargedAtomic: '1000',
        refundedAtomic: '999000',
      }),
      resolve: async (sellerNodeId) => {
        resolved.push(sellerNodeId);
        return true;
      },
      close: async (candidate) => {
        closed.push(candidate.terms.sellerNodeId);
        return { refundedAtomic: '1' };
      },
    },
    entry('seller-a'),
  );
  assert.deepEqual(freed, { refundedAtomic: '0' });
  assert.deepEqual(closed, []);
  assert.deepEqual(resolved, ['seller-a']);
});

void test('a channel the seller has not settled is closed and its refund counts', async () => {
  const freed = await closeIdleCandidate(
    {
      touch: (_sellerNodeId, work) => work(),
      observe: async () => undefined,
      resolve: async () => true,
      close: async () => ({ refundedAtomic: '999000' }),
    },
    entry('seller-a'),
  );
  assert.deepEqual(freed, { refundedAtomic: '999000' });
});
