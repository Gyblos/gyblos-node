import assert from 'node:assert/strict';
import { cp, rm } from 'node:fs/promises';
import { join } from 'node:path';

import fc from 'fast-check';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import type { BuyerSessionPolicy } from '@gyblos/node/session-policy';
import { canonicalJson } from '@gyblos/protocol';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
  UnsentChannelLimitError,
  type SessionSeller,
} from '@gyblos/protocol/payment-session';
import { BatchClientError } from '@gyblos/transport-iroh/batch-client';

import { multisellerLoopback } from './multiseller-session';
import {
  COMMAND_SIZE,
  documented,
  hold,
  MAX_COMMANDS,
  observe,
  OPERATION_MS,
  POOL_POLICY,
  SNAPSHOT_LIMIT,
  TICK_STEPS,
  TOTAL,
  track,
  type PoolReal,
} from './pool-observation';

export interface PoolModel {
  prefixes: number;
}

export function poolModel(): PoolModel {
  return { prefixes: 0 };
}

export function sellerOf(real: PoolReal, index: number) {
  return real.fixture.rigs[index]!.terms.sellerNodeId;
}

async function snapshot(real: PoolReal) {
  if (real.snapshots.length >= SNAPSHOT_LIMIT) return;
  const target = join(real.prefixes, String(real.snapshots.length));
  await cp(real.fixture.paths.directory, target, { recursive: true });
  real.snapshots.push(target);
}

async function reopen(real: PoolReal) {
  const pool = await real.fixture.options.pool(TOTAL);
  real.pool = pool;
  real.buyer = createBuyerSessionPool({
    ...real.fixture.options,
    pool: async () => pool,
    policy: POOL_POLICY,
  });
}

async function shuttered(real: PoolReal) {
  await real.buyer.close();
  await real.pool.dispose();
}

function setAcceptance(real: PoolReal, index: number, broken: boolean) {
  const service = real.fixture.rigs[index]!.seller();
  const original = real.accept.get(index);
  if (!original) return;
  service.accept = broken
    ? async () => {
        throw new Error('synthetic lost approval');
      }
    : original;
}

export async function poolReal(): Promise<{
  real: PoolReal;
  close(): Promise<void>;
}> {
  const funded: string[] = [];
  const fixture = await multisellerLoopback(TOTAL, undefined, async (terms) => {
    funded.push(terms.sellerNodeId);
  });
  const accept = new Map<number, SessionSeller['accept']>();
  for (const [index, rig] of fixture.rigs.entries())
    accept.set(index, rig.seller().accept.bind(rig.seller()));
  const prefixes = join(fixture.rigs[0]!.root, 'prefixes');
  const pool = await fixture.options.pool(TOTAL);
  const real: PoolReal = {
    fixture,
    pool,
    buyer: createBuyerSessionPool({
      ...fixture.options,
      pool: async () => pool,
      policy: POOL_POLICY,
    }),
    clock: fixture.options.now(),
    total: BigInt(TOTAL),
    prefixes,
    funded,
    accept,
    snapshots: [],
    maxima: new Map(),
    flights: new Map(),
    proven: new Map(),
  };
  return {
    real,
    async close() {
      await real.buyer.close().catch(() => undefined);
      await real.pool.dispose().catch(() => undefined);
      await fixture.close();
      await rm(prefixes, { recursive: true, force: true });
    },
  };
}

type Step = (model: PoolModel, real: PoolReal) => Promise<string>;

function poolCommand(
  label: string,
  applies: (model: PoolModel) => boolean,
  step: Step,
): fc.AsyncCommand<PoolModel, PoolReal> {
  return {
    check: applies,
    async run(model, real) {
      const before = await observe(real);
      const outcome = await step(model, real);
      const after = await observe(real);
      hold(real, before, after, `${label}:${outcome}`);
      await snapshot(real);
      model.prefixes = real.snapshots.length;
    },
    toString: () => label,
  };
}

async function executeStep(real: PoolReal, index: number, request: number) {
  const offer = real.fixture.offers[index]!;
  try {
    await real.buyer.execute(
      await offer.quote(request),
      offer.input,
      AbortSignal.timeout(OPERATION_MS),
    );
    return 'admitted';
  } catch (error) {
    return `refused:${documented(error)}`;
  }
}

async function interruptStep(real: PoolReal, index: number, request: number) {
  setAcceptance(real, index, true);
  const outcome = await executeStep(real, index, request);
  setAcceptance(real, index, false);
  return outcome;
}

async function observationStep(
  real: PoolReal,
  index: number,
  confirmed: boolean,
) {
  real.fixture.rigs[index]!.confirmed(confirmed);
  return confirmed ? 'settled' : 'absent';
}

async function repeatStep(real: PoolReal, index: number) {
  const id = sellerOf(real, index);
  const requestId = 'ab'.repeat(16);
  try {
    await real.pool.begin(id, requestId);
  } catch (error) {
    return `refused:${documented(error)}`;
  }
  let second = 'admitted';
  try {
    await real.pool.begin(id, requestId);
  } catch (error) {
    second = documented(error);
  }
  assert.notEqual(second, 'admitted', 'A8 a repeated begin is refused');
  assert.equal(await real.pool.resolve(id, requestId), true);
  assert.equal(
    await real.pool.resolve(id),
    true,
    'A8 a repeated resolve agrees',
  );
  const row = (await real.pool.list()).find(
    (entry) => entry.terms.sellerNodeId === id,
  );
  if (row?.requestId !== null)
    assert.ok(row?.uncertain, 'A8 a retained intent stays uncertain');
  return `repeated:${second}`;
}

async function renewStep(
  real: PoolReal,
  index: number,
  retire: boolean,
  delta: number,
) {
  const id = sellerOf(real, index);
  const row = (await real.pool.list()).find(
    (entry) => entry.terms.sellerNodeId === id,
  );
  const channelId = row?.stored?.snapshot.channelId ?? '';
  if (!row || !channelId) return 'unavailable';
  try {
    await real.pool.renew(
      id,
      channelId,
      { ...row.terms, expiresAt: row.terms.expiresAt + delta },
      retire,
    );
    return 'renewed';
  } catch (error) {
    return `refused:${documented(error)}`;
  }
}

async function maintenanceStep(real: PoolReal, closing: boolean) {
  try {
    if (closing) await real.buyer.settle(AbortSignal.timeout(OPERATION_MS));
    else await real.buyer.reconcile(AbortSignal.timeout(OPERATION_MS));
    return closing ? 'settled' : 'reconciled';
  } catch (error) {
    return `refused:${documented(error)}`;
  }
}

async function closeStep(real: PoolReal, index: number) {
  try {
    await real.buyer.closeChannel(
      sellerOf(real, index),
      AbortSignal.timeout(OPERATION_MS),
    );
    return 'closed';
  } catch (error) {
    return `refused:${documented(error)}`;
  }
}

async function allocateOverStep(real: PoolReal) {
  const funded = real.funded.length;
  await assert.rejects(
    real.pool.allocate({
      ...real.fixture.rigs[1]!.terms,
      sellerNodeId: '78'.repeat(32),
      depositAtomic: String(real.total + 1n),
    }),
    UnsentChannelLimitError,
  );
  assert.equal(
    real.funded.length,
    funded,
    'A1 an over-budget allocation funds no deposit',
  );
  return 'refused';
}

function rewindCommand(bound: number): fc.AsyncCommand<PoolModel, PoolReal> {
  return {
    check: (model) => model.prefixes > bound,
    async run(model, real) {
      const target = real.snapshots[bound]!;
      await shuttered(real);
      await rm(real.fixture.paths.directory, { recursive: true, force: true });
      await cp(target, real.fixture.paths.directory, { recursive: true });
      await reopen(real);
      const after = await observe(real);
      assert.ok(
        after.committed <= real.total,
        `A7 budget after crash ${bound}`,
      );
      real.maxima.clear();
      real.flights.clear();
      real.proven.clear();
      real.snapshots.length = bound;
      model.prefixes = bound;
      track(real, after);
    },
    toString: () => `crash(prefix ${bound})`,
  };
}

export function poolCommands(): fc.Arbitrary<
  Iterable<fc.AsyncCommand<PoolModel, PoolReal>>
> {
  const seller = fc.integer({ min: 0, max: 1 });
  const request = fc.integer({ min: 10, max: 60 });
  const delta = fc.constantFrom(1, 600_000);
  return fc.commands(
    [
      fc.tuple(seller, request).map(([index, id]) =>
        poolCommand(
          `execute(seller ${index}, request ${id})`,
          () => true,
          (_model, real) => executeStep(real, index, id),
        ),
      ),
      fc.constant(
        poolCommand(
          `settle()`,
          () => true,
          (_model, real) => maintenanceStep(real, true),
        ),
      ),
      fc.constant(
        poolCommand(
          `reconcile()`,
          () => true,
          (_model, real) => maintenanceStep(real, false),
        ),
      ),
      seller.map((index) =>
        poolCommand(
          `close-channel(seller ${index})`,
          () => true,
          (_model, real) => closeStep(real, index),
        ),
      ),
      fc.tuple(seller, fc.boolean(), delta).map(([index, retire, step]) =>
        poolCommand(
          `renew(seller ${index}, retire ${retire}, +${step})`,
          () => true,
          (_model, real) => renewStep(real, index, retire, step),
        ),
      ),
      fc.tuple(seller, request).map(([index, id]) =>
        poolCommand(
          `interrupt(seller ${index}, request ${id})`,
          () => true,
          (_model, real) => interruptStep(real, index, id),
        ),
      ),
      fc.tuple(seller, fc.boolean()).map(([index, confirmed]) =>
        poolCommand(
          `observation(seller ${index}, confirmed ${confirmed})`,
          () => true,
          (_model, real) => observationStep(real, index, confirmed),
        ),
      ),
      fc.constantFrom(...TICK_STEPS).map((step) =>
        poolCommand(
          `tick(${step})`,
          () => true,
          async (_model, real) => {
            real.clock += step;
            for (const rig of real.fixture.rigs) rig.time(real.clock);
            return `clock ${real.clock}`;
          },
        ),
      ),
      fc.constant(
        poolCommand(
          'restart()',
          () => true,
          async (_model, real) => {
            await shuttered(real);
            await reopen(real);
            return 'reopened';
          },
        ),
      ),
      fc.constant(
        poolCommand(
          'allocate-over-budget()',
          () => true,
          (_model, real) => allocateOverStep(real),
        ),
      ),
      seller.map((index) =>
        poolCommand(
          `repeat-begin(seller ${index})`,
          () => true,
          (_model, real) => repeatStep(real, index),
        ),
      ),
      fc
        .integer({ min: 0, max: SNAPSHOT_LIMIT - 1 })
        .map((bound) => rewindCommand(bound)),
    ],
    { maxCommands: MAX_COMMANDS, size: COMMAND_SIZE },
  );
}
