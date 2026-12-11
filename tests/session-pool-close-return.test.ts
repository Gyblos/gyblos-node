import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { WITHDRAW_STEPS } from '@gyblos/node/buyer-withdraw';
import {
  inspectBatchPool,
  type BatchRecoveryResult,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

const GRACE_SECONDS = 900;
const MS_PER_SECOND = 1000;

type Fixture = Awaited<ReturnType<typeof multisellerLoopback>>;

async function requestedClose(f: Fixture, nodeId: string) {
  const { state } = batchPoolChannelPaths(f.paths, nodeId);
  const record: unknown = JSON.parse(await readFile(state, 'utf8'));
  assert.ok(typeof record === 'object' && record !== null);
  await writeFile(
    state,
    JSON.stringify({ ...record, state: SESSION_STATES.CLOSING }),
    { mode: 0o600 },
  );
}

function waiting(channelId: string): BatchRecoveryResult {
  return {
    channelId,
    step: WITHDRAW_STEPS.WAITING,
    transaction: null,
    confirmed: true,
    retryAfterSeconds: GRACE_SECONDS,
    settlement: null,
    failure: null,
    failurePhase: null,
  };
}

async function closing(t: TestContext, uncertain = false) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const signal = new AbortController().signal;
  const first = createBuyerSessionPool(f.options);
  if (uncertain)
    t.mock.method(f.a.seller(), 'accept', async () => {
      throw new Error('synthetic lost approval');
    });
  await Promise.allSettled([
    first.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal),
  ]);
  await first.close();
  await requestedClose(f, f.a.terms.sellerNodeId);
  const calls: number[] = [];
  const buyer = createBuyerSessionPool({
    ...f.options,
    withdrawExpired: async (entry) => {
      calls.push(f.a.now());
      return waiting(entry.stored?.snapshot.channelId ?? '');
    },
  });
  t.after(buyer.close);
  return { f, buyer, signal, calls };
}

void test('a channel whose close was requested on chain is continued by the running buyer every check, before the channel expires', async (t) => {
  const { f, buyer, signal, calls } = await closing(t);
  const [row] = await inspectBatchPool(f.paths);
  assert.equal(row?.stored?.snapshot.state, SESSION_STATES.CLOSING);
  const start = f.a.now();
  assert.ok(start < row.terms.expiresAt);
  await buyer.returnExpired(signal);
  f.a.time(start + (GRACE_SECONDS * MS_PER_SECOND) / 2);
  await buyer.returnExpired(signal);
  f.a.time(start + GRACE_SECONDS * MS_PER_SECOND);
  await buyer.returnExpired(signal);
  assert.deepEqual(calls, [
    start,
    start + (GRACE_SECONDS * MS_PER_SECOND) / 2,
    start + GRACE_SECONDS * MS_PER_SECOND,
  ]);
});

void test('an ordinary expired closing channel is still checked on every tick after a waiting step', async (t) => {
  const { f, buyer, signal, calls } = await closing(t);
  const [row] = await inspectBatchPool(f.paths);
  assert.ok(row);
  const expired =
    row.terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs;
  f.a.time(expired);
  await buyer.returnExpired(signal);
  f.a.time(expired + BATCH_SESSION_DEFAULTS.expiredCheckMs);
  await buyer.returnExpired(signal);
  assert.deepEqual(calls, [
    expired,
    expired + BATCH_SESSION_DEFAULTS.expiredCheckMs,
  ]);
});

void test('a requested close with an uncertain payment is never withdrawn by the running buyer', async (t) => {
  const { f, buyer, signal, calls } = await closing(t, true);
  const [row] = await inspectBatchPool(f.paths);
  assert.equal(row?.uncertain, true);
  f.a.time(f.a.now() + GRACE_SECONDS * MS_PER_SECOND);
  await buyer.returnExpired(signal);
  assert.deepEqual(calls, []);
});
