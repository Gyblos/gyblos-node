import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { HTTP_STATUS } from '@gyblos/config';
import { UnsentBalanceFreeingError } from '@gyblos/node/buyer-paid-error';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { freeIdleDeposits } from '@gyblos/node/idle-deposit-release';
import { UnsentChannelLimitError } from '@gyblos/protocol/payment-session';

import { OPENING, row } from './support/buyer-idle-rows';

void test('a shortfall that the idle channels cannot cover closes nothing', async () => {
  const closed: string[] = [];
  const available = await freeIdleDeposits({
    sellerNodeId: OPENING,
    candidates: [row('seller-a', { cumulative: '985000' })],
    available: 0n,
    target: 20_000n,
    close: async (entry) => {
      closed.push(entry.terms.sellerNodeId);
      return { refundedAtomic: '15000' };
    },
    signal: new AbortController().signal,
  });
  assert.equal(available, 0n);
  assert.deepEqual(closed, []);
});

void test('the least recently used channel closes first and only as many as the target needs', async () => {
  const closed: string[] = [];
  const available = await freeIdleDeposits({
    sellerNodeId: OPENING,
    candidates: [
      row('seller-a', { lastActivity: 10 }),
      row('seller-b', { lastActivity: 20 }),
      row('seller-c', { lastActivity: 30 }),
    ],
    available: 0n,
    target: 20_000n,
    close: async (entry) => {
      closed.push(entry.terms.sellerNodeId);
      return { refundedAtomic: '999272' };
    },
    signal: new AbortController().signal,
  });
  assert.deepEqual(closed, ['seller-a']);
  assert.equal(available, 999_272n);
});

void test('each settled refund adds once to the balance, in order, until the target is reached', async () => {
  const closed: string[] = [];
  const refunds: Record<string, string> = {
    'seller-a': '15000',
    'seller-b': '4000',
    'seller-c': '90000',
  };
  const available = await freeIdleDeposits({
    sellerNodeId: OPENING,
    candidates: [
      row('seller-a', { lastActivity: 1 }),
      row('seller-b', { lastActivity: 2 }),
      row('seller-c', { lastActivity: 3 }),
    ],
    available: 1_000n,
    target: 20_000n,
    close: async (entry) => {
      const id = entry.terms.sellerNodeId;
      closed.push(id);
      return { refundedAtomic: refunds[id]! };
    },
    signal: new AbortController().signal,
  });
  assert.deepEqual(closed, ['seller-a', 'seller-b']);
  assert.equal(available, 1_000n + 15_000n + 4_000n);
});

void test('a cooperative close that does not return in time refuses the question and closes no further channel', async () => {
  const closed: string[] = [];
  await assert.rejects(
    freeIdleDeposits({
      sellerNodeId: OPENING,
      candidates: [
        row('seller-a', { lastActivity: 1 }),
        row('seller-b', { lastActivity: 2 }),
      ],
      available: 0n,
      target: 20_000n,
      close: async (entry) => {
        closed.push(entry.terms.sellerNodeId);
        return undefined;
      },
      signal: new AbortController().signal,
    }),
    (error: unknown) =>
      error instanceof UnsentBalanceFreeingError &&
      error.code === PAID_BUYER_CODES.BALANCE_FREEING &&
      error.neverSent === true &&
      error.nodeId === OPENING,
  );
  assert.deepEqual(closed, ['seller-a']);
});

void test('a failed close refuses the question, while an abort still propagates', async () => {
  await assert.rejects(
    freeIdleDeposits({
      sellerNodeId: OPENING,
      candidates: [row('seller-a', { lastActivity: 1 })],
      available: 0n,
      target: 20_000n,
      close: async () => {
        throw new Error('synthetic close failure');
      },
      signal: new AbortController().signal,
    }),
    UnsentBalanceFreeingError,
  );
  const aborted = new AbortController();
  aborted.abort(new Error('caller left'));
  await assert.rejects(
    freeIdleDeposits({
      sellerNodeId: OPENING,
      candidates: [row('seller-a', { lastActivity: 1 })],
      available: 0n,
      target: 20_000n,
      close: async () => {
        aborted.signal.throwIfAborted();
        return { refundedAtomic: '1' };
      },
      signal: aborted.signal,
    }),
    (error: unknown) => error === aborted.signal.reason,
  );
});

void test('a target already covered closes nothing', async () => {
  const closed: string[] = [];
  const available = await freeIdleDeposits({
    sellerNodeId: OPENING,
    candidates: [row('seller-a', { lastActivity: 1 })],
    available: 50_000n,
    target: 20_000n,
    close: async (entry) => {
      closed.push(entry.terms.sellerNodeId);
      return { refundedAtomic: '1' };
    },
    signal: new AbortController().signal,
  });
  assert.equal(available, 50_000n);
  assert.deepEqual(closed, []);
});

void test('a question refused while idle channels free their deposit is never sent and asks to retry later', () => {
  const view = classifyPaidError(
    new UnsentBalanceFreeingError('synthetic-seller'),
  );
  assert.equal(view?.code, PAID_BUYER_CODES.BALANCE_FREEING);
  assert.equal(view?.status, HTTP_STATUS.tooManyRequests);
  assert.equal(view?.neverSent, true);
});

void test('a close that fails or does not return records its diagnostic code', async () => {
  const codes: string[] = [];
  await assert.rejects(
    freeIdleDeposits({
      sellerNodeId: OPENING,
      candidates: [row('seller-a', { lastActivity: 1 })],
      available: 0n,
      target: 20_000n,
      close: async () => {
        throw new Error('synthetic close failure');
      },
      report: (code) => codes.push(code),
      signal: new AbortController().signal,
    }),
    UnsentBalanceFreeingError,
  );
  await assert.rejects(
    freeIdleDeposits({
      sellerNodeId: OPENING,
      candidates: [row('seller-a', { lastActivity: 1 })],
      available: 0n,
      target: 20_000n,
      close: async () => undefined,
      report: (code) => codes.push(code),
      signal: new AbortController().signal,
    }),
    UnsentBalanceFreeingError,
  );
  assert.deepEqual(codes, [
    'IDLE_DEPOSIT_CLOSE_FAILED',
    'IDLE_DEPOSIT_CLOSE_UNSETTLED',
  ]);
});

void test('a channel the seller already settled is not closed, and a remainder that cannot cover the floor closes nothing', async () => {
  const closed: string[] = [];
  const available = await freeIdleDeposits({
    sellerNodeId: OPENING,
    candidates: [
      row('seller-settled', { lastActivity: 1 }),
      row('seller-open', { lastActivity: 2, cumulative: '985000' }),
    ],
    available: 0n,
    target: 20_000n,
    observe: async (entry) => entry.terms.sellerNodeId === 'seller-settled',
    close: async (entry) => {
      closed.push(entry.terms.sellerNodeId);
      return { refundedAtomic: '15000' };
    },
    signal: new AbortController().signal,
  });
  assert.equal(available, 0n);
  assert.deepEqual(closed, []);
});

void test('a seller whose observation fails refuses the question before any channel closes', async () => {
  const closed: string[] = [];
  const codes: string[] = [];
  await assert.rejects(
    freeIdleDeposits({
      sellerNodeId: OPENING,
      candidates: [row('seller-a', { lastActivity: 1 })],
      available: 0n,
      target: 20_000n,
      observe: async () => {
        throw new Error('synthetic observe failure');
      },
      close: async (entry) => {
        closed.push(entry.terms.sellerNodeId);
        return { refundedAtomic: '999272' };
      },
      report: (code) => codes.push(code),
      signal: new AbortController().signal,
    }),
    UnsentBalanceFreeingError,
  );
  assert.deepEqual(closed, []);
  assert.deepEqual(codes, ['IDLE_DEPOSIT_CLOSE_FAILED']);
});

void test('the channel and continue limit checks see the planned closes before any channel closes', async () => {
  const closed: string[] = [];
  const planned: string[][] = [];
  await assert.rejects(
    freeIdleDeposits({
      sellerNodeId: OPENING,
      candidates: [row('seller-a', { lastActivity: 1 })],
      available: 0n,
      target: 20_000n,
      check: async (plan) => {
        planned.push(plan.map((entry) => entry.terms.sellerNodeId));
        throw new UnsentChannelLimitError(OPENING);
      },
      close: async (entry) => {
        closed.push(entry.terms.sellerNodeId);
        return { refundedAtomic: '999272' };
      },
      signal: new AbortController().signal,
    }),
    UnsentChannelLimitError,
  );
  assert.deepEqual(planned, [['seller-a']]);
  assert.deepEqual(closed, []);
});
