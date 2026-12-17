import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { HTTP_STATUS } from '@gyblos/config';
import { UnsentBalanceFreeingError } from '@gyblos/node/buyer-paid-error';
import {
  freeIdleDeposits,
  idleOpenChannels,
  refundableAtomic,
} from '@gyblos/node/buyer-pool-release';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { openingFloorAtomic } from '@gyblos/node/session-policy';
import type { BatchPoolEntry } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_STATES,
  type SessionState,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

const NOW = 1_000_000;
const HOUR = 3_600_000;
const DEPOSIT = '1000000';
const QUESTION = '20000';
const OPENING = 'opening-seller';

interface Row {
  cumulative?: string;
  deposit?: string;
  lastActivity?: number;
  ready?: boolean;
  requestId?: string | null;
  uncertain?: boolean;
  state?: SessionState;
  reserved?: string;
  pending?: boolean;
  recoverable?: boolean;
  openingPending?: boolean;
  notCreated?: boolean;
  released?: boolean;
  empty?: boolean;
  legacy?: boolean;
  expiresAt?: number;
  channelId?: string;
}

function row(sellerNodeId: string, options: Row = {}): BatchPoolEntry {
  const depositAtomic = options.deposit ?? DEPOSIT;
  const expiresAt = options.expiresAt ?? NOW + HOUR;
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
    depositAtomic,
    expiresAt,
    withdrawDelaySeconds: 900,
  };
  return {
    terms,
    legacy: options.legacy ?? false,
    ready: options.ready ?? true,
    requestId: options.requestId ?? null,
    uncertain: options.uncertain ?? false,
    refundedAtomic: '0',
    stored: {
      terms,
      snapshot: {
        channelId: options.channelId ?? `channel-${sellerNodeId}`,
        state: options.state ?? SESSION_STATES.OPEN,
        expiresAt,
        cumulativeAtomic: options.cumulative ?? '728',
        reservedAtomic: options.reserved ?? '0',
      },
      pending: options.pending ?? false,
      recoverable: options.recoverable ?? false,
      lastActivity: options.lastActivity ?? 0,
      ...(options.openingPending && { openingPending: true as const }),
      ...(options.notCreated && { notCreated: true as const }),
      ...(options.released && { released: true as const }),
      ...(options.empty && { empty: true as const }),
    },
  };
}

const idle = (entries: readonly BatchPoolEntry[], busy: string[] = []) =>
  idleOpenChannels(entries, {
    sellerNodeId: OPENING,
    now: NOW,
    busy: (sellerNodeId) => busy.includes(sellerNodeId),
  }).map((entry) => entry.terms.sellerNodeId);

void test('idle channels are chosen least recently used first, ties by seller id', () => {
  assert.deepEqual(
    idle([
      row('seller-c', { lastActivity: 300 }),
      row('seller-a', { lastActivity: 100 }),
      row('seller-b', { lastActivity: 100 }),
    ]),
    ['seller-a', 'seller-b', 'seller-c'],
  );
});

void test('a channel is never chosen while a request, a reservation, an uncertain payment or a pending state holds it', () => {
  const held = [
    row('in-flight', { requestId: 'request-1' }),
    row('uncertain', { uncertain: true }),
    row('reserved', { reserved: '5000' }),
    row('pending', { pending: true }),
    row('recoverable', { recoverable: true }),
    row('busy-here'),
  ];
  assert.deepEqual(idle(held, ['busy-here']), []);
});

void test('a channel that is opening, closing, closed, unsent, renewing or legacy is never chosen', () => {
  const others = [
    row('opening', { state: SESSION_STATES.OPENING }),
    row('closing', { state: SESSION_STATES.CLOSING }),
    row('closed', { state: SESSION_STATES.CLOSED }),
    row('opening-pending', { openingPending: true }),
    row('not-created', { notCreated: true }),
    row('released', { released: true }),
    row('empty', { empty: true }),
    row('renewing', { ready: false }),
    row('legacy', { legacy: true }),
  ];
  assert.deepEqual(idle(others), []);
});

void test('an expired channel is left to the expiry return, and a channel with nothing to refund is not closed for it', () => {
  assert.deepEqual(
    idle([
      row('expired', { expiresAt: NOW }),
      row('spent-out', { cumulative: DEPOSIT }),
    ]),
    [],
  );
});

void test('the seller being opened keeps its own channel', () => {
  assert.deepEqual(idle([row(OPENING, { lastActivity: 1 })]), []);
});

void test('a channel refunds its unspent deposit', () => {
  assert.equal(
    refundableAtomic(row('seller-a', { cumulative: '728' })),
    999_272n,
  );
});

void test('the opening floor is the minimum deposit or the question reserve, whichever is larger', () => {
  assert.equal(openingFloorAtomic(QUESTION), 20_000n);
  assert.equal(openingFloorAtomic('1000'), 10_000n);
});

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

void test('a retired channel is never chosen to free a deposit', () => {
  const chosen = idleOpenChannels([row('seller-a')], {
    sellerNodeId: OPENING,
    now: NOW,
    busy: () => false,
    retired: () => true,
  }).map((entry) => entry.terms.sellerNodeId);
  assert.deepEqual(chosen, []);
});
