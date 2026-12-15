import assert from 'node:assert/strict';

import { buyerChannelRows } from '@gyblos/node/buyer-channels';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BUYER_CHANNEL_STATES, PAID_BUYER_CODES } from '@gyblos/node/constants';
import type { BuyerSessionPolicy } from '@gyblos/node/session-policy';
import {
  inspectBatchPool,
  type BatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
  type SessionSeller,
} from '@gyblos/protocol/payment-session';
import { BatchClientError } from '@gyblos/transport-iroh/batch-client';

import { multisellerLoopback } from './multiseller-session';

type Fixture = Awaited<ReturnType<typeof multisellerLoopback>>;
type Buyer = ReturnType<typeof createBuyerSessionPool>;

const CHANNEL_STATES = new Set<string>(Object.values(BUYER_CHANNEL_STATES));
const SESSION_MAX_ATOMIC = 200n;

export const POOL_POLICY: BuyerSessionPolicy = {
  depositAtomic: '10000',
  renewalBudgetAtomic: '20000',
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  lifetimeMs: 3600000,
  withdrawDelaySeconds: 900,
};
export const TOTAL = '20000';
export const MAX_COMMANDS = 12;
export const COMMAND_SIZE = 'max' as const;
export const SNAPSHOT_LIMIT = 12;
export const OPERATION_MS = 30_000;
export const TICK_STEPS = [1, 600_000, 3_600_000] as const;
const DOCUMENTED = new Set<string>([
  ...Object.values(SESSION_CODES),
  ...Object.values(PAID_EXECUTION_CODES),
  ...Object.values(PAID_BUYER_CODES),
]);

export function documented(error: unknown) {
  if (error instanceof PaymentSessionError) return error.code;
  if (error instanceof BatchClientError) return error.code;
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    if (typeof code === 'string' && DOCUMENTED.has(code)) return code;
  }
  throw error;
}

export interface PoolReal {
  fixture: Fixture;
  buyer: Buyer;
  pool: BatchBuyerPool;
  clock: number;
  total: bigint;
  prefixes: string;
  funded: string[];
  accept: Map<number, SessionSeller['accept']>;
  snapshots: string[];
  maxima: Map<string, bigint>;
  flights: Map<string, { requestId: string; terms: string; channelId: string }>;
  proven: Map<string, bigint>;
}

interface RowObservation {
  seller: string;
  channelId: string;
  cumulative: bigint;
  deposit: bigint;
  refunded: bigint;
  prior: bigint;
  pending: boolean;
  uncertain: boolean;
  requestId: string | null;
  terms: string;
}

interface Observation {
  rows: RowObservation[];
  committed: bigint;
  available: bigint | null;
  viewJson: string;
  shuffledViewJson: string;
  views: { state: string; returns: bigint | null; deposit: bigint }[];
}

export async function observe(real: PoolReal): Promise<Observation> {
  const entries = await inspectBatchPool(real.fixture.paths);
  const funds = await real.pool.budget();
  const rows = buyerChannelRows(entries, real.clock);
  const order = (
    left: { sellerNodeId: string },
    right: { sellerNodeId: string },
  ) => left.sellerNodeId.localeCompare(right.sellerNodeId);
  return {
    rows: entries.map((entry) => ({
      seller: entry.terms.sellerNodeId,
      channelId: entry.stored?.snapshot.channelId ?? '',
      cumulative: BigInt(entry.stored?.snapshot.cumulativeAtomic ?? '0'),
      deposit: BigInt(entry.terms.depositAtomic),
      refunded: BigInt(entry.refundedAtomic),
      prior: BigInt(entry.priorSpentAtomic ?? '0'),
      pending: entry.stored?.pending === true,
      uncertain: entry.uncertain,
      requestId: entry.requestId,
      terms: canonicalJson(entry.terms),
    })),
    committed: BigInt(funds.committedAtomic),
    available:
      funds.availableAtomic === null ? null : BigInt(funds.availableAtomic),
    viewJson: canonicalJson([...rows].sort(order)),
    shuffledViewJson: canonicalJson([...rows].reverse().sort(order)),
    views: rows.map((row) => ({
      state: row.state,
      returns: row.returnsAtomic === null ? null : BigInt(row.returnsAtomic),
      deposit: BigInt(row.depositAtomic),
    })),
  };
}

export function track(real: PoolReal, after: Observation) {
  for (const row of after.rows) {
    if (row.channelId) {
      const known = real.maxima.get(row.channelId) ?? 0n;
      real.maxima.set(
        row.channelId,
        row.cumulative > known ? row.cumulative : known,
      );
      const proven = real.proven.get(row.seller) ?? 0n;
      const seen = row.prior + row.cumulative;
      real.proven.set(row.seller, seen > proven ? seen : proven);
    }
    if (row.requestId === null) real.flights.delete(row.seller);
    else
      real.flights.set(row.seller, {
        requestId: row.requestId,
        terms: row.terms,
        channelId: row.channelId,
      });
  }
}

export function hold(
  real: PoolReal,
  before: Observation,
  after: Observation,
  action: string,
) {
  assert.ok(
    after.committed <= real.total,
    `A1 budget ${after.committed} exceeds ${real.total} after ${action}`,
  );
  if (after.available !== null)
    assert.equal(
      after.available,
      real.total - after.committed,
      `A1 available budget after ${action}`,
    );
  assert.equal(after.viewJson, after.shuffledViewJson, `A9 view determinism`);
  for (const row of after.rows) {
    assert.ok(
      row.refunded <= row.deposit,
      `A1 refunded exceeds deposit after ${action}`,
    );
    assert.ok(
      row.cumulative <= row.deposit,
      `A3 charge ${row.cumulative} exceeds deposit ${row.deposit} after ${action}`,
    );
  }
  for (const view of after.views) {
    assert.ok(
      CHANNEL_STATES.has(view.state),
      `A9 unknown channel state ${view.state} after ${action}`,
    );
    if (view.returns !== null)
      assert.ok(
        view.returns <= view.deposit,
        `A2 returns exceed deposit after ${action}`,
      );
  }
  const admitted = action.endsWith(':admitted');
  for (const previous of before.rows) {
    const row = after.rows.find((entry) => entry.seller === previous.seller);
    assert.ok(row, `A5 row disappeared after ${action}`);
    if (previous.channelId === row.channelId && row.channelId)
      assert.ok(
        row.cumulative >= (real.maxima.get(row.channelId) ?? 0n),
        `A3 cumulative fell to ${row.cumulative} after ${action}`,
      );
    const flight = real.flights.get(row.seller);
    if (flight && row.requestId === flight.requestId) {
      assert.equal(row.terms, flight.terms, `A4 terms moved in flight`);
      assert.equal(row.channelId, flight.channelId, `A4 channel moved`);
    }
    if (previous.uncertain && !row.uncertain) {
      assert.equal(row.channelId, previous.channelId, `A5 channel moved`);
      assert.ok(!row.pending, `A5 uncertainty cleared with an open request`);
      const delta = row.cumulative - previous.cumulative;
      if (admitted)
        assert.ok(
          delta <= SESSION_MAX_ATOMIC,
          `A5 ${delta} atomic charged while clearing one uncertainty`,
        );
      else assert.equal(delta, 0n, `A5 uncertainty cleared with a charge move`);
    }
    if (previous.uncertain && row.uncertain && admitted)
      assert.fail(`A5 admission while uncertain (${action})`);
    assert.ok(row.prior >= previous.prior, `A6 prior spending fell`);
    assert.ok(
      row.prior - previous.prior <= previous.prior + previous.cumulative,
      `A6 recovery credited more than the record proves`,
    );
    assert.ok(
      row.prior <= (real.proven.get(row.seller) ?? 0n) + previous.cumulative,
      `A6 credit beyond proven spending`,
    );
  }
  track(real, after);
}
