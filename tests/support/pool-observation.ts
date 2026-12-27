import assert from 'node:assert/strict';

import { BUYER_ROUTING_CODES } from '@gyblos/core/constants';
import { buyerChannelRows } from '@gyblos/node/buyer-channels';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BUYER_CHANNEL_STATES, PAID_BUYER_CODES } from '@gyblos/node/constants';
import {
  inspectBatchPool,
  type BatchBuyerPool,
  type BatchPoolEntry,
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

export const TOTAL = '40000';
export const MAX_COMMANDS = 12;
export const COMMAND_SIZE = 'max' as const;
export const SNAPSHOT_LIMIT = 12;
export const OPERATION_MS = 30_000;
export const UNSEEN_CHAIN_MS = 3_000;
export const TICK_STEPS = [1, 600_000] as const;
const DOCUMENTED = new Set<string>([
  ...Object.values(SESSION_CODES),
  ...Object.values(PAID_EXECUTION_CODES),
  ...Object.values(PAID_BUYER_CODES),
  BUYER_ROUTING_CODES.BUSY,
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
  funded: { seller: string; previous: BatchPoolEntry | undefined }[];
  accept: Map<number, SessionSeller['accept']>;
  snapshots: string[];
  maxima: Map<string, bigint>;
  flights: Map<string, { requestId: string; terms: string; channelId: string }>;
  charge?: bigint;
  unseen: Set<number>;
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
  fundings: number;
  committed: bigint;
  available: bigint | null;
  viewJson: string;
  shuffledViewJson: string;
  views: { state: string; returns: bigint | null; deposit: bigint }[];
}

export function sellerOf(real: PoolReal, index: number) {
  return real.fixture.rigs[index]!.terms.sellerNodeId;
}

function observedRow(entry: BatchPoolEntry): RowObservation {
  return {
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
  };
}

export async function observe(real: PoolReal): Promise<Observation> {
  const entries = await inspectBatchPool(real.fixture.paths);
  const funds = await real.pool.budget();
  const rows = buyerChannelRows(entries, real.clock);
  const reversed = buyerChannelRows([...entries].reverse(), real.clock);
  const order = (
    left: { sellerNodeId: string },
    right: { sellerNodeId: string },
  ) => left.sellerNodeId.localeCompare(right.sellerNodeId);
  return {
    rows: entries.map(observedRow),
    fundings: real.funded.length,
    committed: BigInt(funds.committedAtomic),
    available:
      funds.availableAtomic === null ? null : BigInt(funds.availableAtomic),
    viewJson: canonicalJson([...rows].sort(order)),
    shuffledViewJson: canonicalJson([...reversed].sort(order)),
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

function settledBeforeReplacement(
  real: PoolReal,
  before: Observation,
  previous: RowObservation,
  replacement: RowObservation,
) {
  const closed = real.funded
    .slice(before.fundings)
    .find((entry) => entry.seller === previous.seller)?.previous;
  assert.ok(closed?.stored?.settled, 'A5 channel moved before settlement');
  assert.equal(closed.requestId, null, 'A5 request still in flight at renewal');
  assert.equal(closed.uncertain, false, 'A5 uncertain at renewal');
  assert.equal(
    closed.refundedAtomic,
    closed.stored.settlementRefundAtomic,
    'A5 missing refund at renewal',
  );
  const charge = closed.stored.settlementChargeAtomic;
  assert.ok(charge !== undefined, 'A6 settlement charge missing');
  const resolved = observedRow(closed);
  assert.equal(
    resolved.prior,
    previous.prior,
    'A6 prior changed before renewal',
  );
  assert.equal(
    replacement.prior,
    previous.prior + BigInt(charge),
    'A6 settlement charge not carried forward',
  );
  return resolved;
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
    const delta = row.cumulative - previous.cumulative;
    if (admitted && delta > 0n && real.charge === undefined)
      real.charge = delta;
    if (admitted && delta > 0n && real.charge !== undefined)
      assert.equal(
        delta,
        real.charge,
        `A3 ${delta} atomic charged in one request after ${action}`,
      );
    if (
      previous.uncertain &&
      (!row.uncertain || row.channelId !== previous.channelId)
    ) {
      const resolved =
        row.channelId === previous.channelId
          ? row
          : settledBeforeReplacement(real, before, previous, row);
      assert.equal(resolved.channelId, previous.channelId, `A5 channel moved`);
      assert.ok(
        !resolved.pending,
        `A5 uncertainty cleared with an open request`,
      );
      const gain = resolved.cumulative - previous.cumulative;
      assert.ok(
        gain === 0n || gain === real.charge,
        `A5 ${gain} atomic charged while clearing one uncertainty`,
      );
    }
    assert.ok(row.prior >= previous.prior, `A6 prior spending fell`);
    assert.ok(
      row.prior - previous.prior <= previous.prior + previous.cumulative,
      `A6 recovery credited more than the record proves`,
    );
  }
  track(real, after);
}
