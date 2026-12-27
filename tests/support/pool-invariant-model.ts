import assert from 'node:assert/strict';
import { cp, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import fc from 'fast-check';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import type { SessionSeller } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './multiseller-session';
import {
  COMMAND_SIZE,
  hold,
  MAX_COMMANDS,
  observe,
  sellerOf,
  SNAPSHOT_LIMIT,
  TICK_STEPS,
  TOTAL,
  track,
  type PoolReal,
} from './pool-observation';
import {
  allocateOverStep,
  closeStep,
  executeStep,
  interruptStep,
  maintenanceStep,
  observationStep,
  renewStep,
  reopen,
  repeatStep,
  shuttered,
} from './pool-steps';

export interface PoolModel {
  prefixes: number;
  charged: Set<string>;
}

export function poolModel(): PoolModel {
  return { prefixes: 0, charged: new Set() };
}

async function manifest(directory: string, relative = ''): Promise<string[]> {
  const entries = await readdir(join(directory, relative), {
    withFileTypes: true,
  });
  const rows: string[] = [];
  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    const path = join(relative, entry.name);
    if (entry.isDirectory()) rows.push(...(await manifest(directory, path)));
    else {
      const info = await stat(join(directory, path));
      rows.push(`${path}:${info.size}:${info.mtimeMs}`);
    }
  }
  return rows;
}

export async function snapshot(real: PoolReal) {
  if (real.snapshots.length >= SNAPSHOT_LIMIT) return;
  const source = real.fixture.paths.directory;
  const target = join(real.prefixes, String(real.snapshots.length));
  for (let attempt = 0; ; attempt += 1) {
    await rm(target, { recursive: true, force: true });
    const before = (await manifest(source)).join('\n');
    await cp(source, target, { recursive: true });
    if ((await manifest(source)).join('\n') === before) break;
    assert.ok(
      attempt < 3,
      `A7 the prefix at ${target} kept changing while it was copied`,
    );
  }
  real.snapshots.push(target);
}

export async function poolReal(): Promise<{
  real: PoolReal;
  close(): Promise<void>;
}> {
  const funded: PoolReal['funded'] = [];
  const fixture = await multisellerLoopback(TOTAL, undefined, async (terms) => {
    const entries = await inspectBatchPool(fixture.paths);
    const seller = terms.sellerNodeId;
    funded.push({
      seller,
      previous: entries.find((row) => row.terms.sellerNodeId === seller),
    });
  });
  const accept = new Map<number, SessionSeller['accept']>();
  for (const [index, rig] of fixture.rigs.entries())
    accept.set(index, rig.seller().accept.bind(rig.seller()));
  const pool = await fixture.options.pool(TOTAL);
  const real: PoolReal = {
    fixture,
    pool,
    buyer: createBuyerSessionPool({
      ...fixture.options,
      pool: async () => pool,
      policy: { ...fixture.options.policy, renewalBudgetAtomic: TOTAL },
    }),
    clock: fixture.options.now(),
    total: BigInt(TOTAL),
    prefixes: join(fixture.rigs[0]!.root, 'prefixes'),
    funded,
    accept,
    snapshots: [],
    maxima: new Map(),
    flights: new Map(),
    charge: undefined,
    unseen: new Set(),
  };
  return {
    real,
    async close() {
      await real.buyer.close().catch(() => undefined);
      await real.pool.dispose().catch(() => undefined);
      await fixture.close();
      for (const rig of fixture.rigs)
        await rm(rig.root, { recursive: true, force: true });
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

export async function restorePrefix(real: PoolReal, bound: number) {
  const target = real.snapshots[bound]!;
  await shuttered(real);
  await rm(real.fixture.paths.directory, { recursive: true, force: true });
  await cp(target, real.fixture.paths.directory, { recursive: true });
  await reopen(real);
  const after = await observe(real);
  assert.ok(after.committed <= real.total, `A7 budget after crash ${bound}`);
  real.maxima.clear();
  real.flights.clear();
  real.snapshots.length = bound;
  track(real, after);
  return after;
}

function rewindCommand(bound: number): fc.AsyncCommand<PoolModel, PoolReal> {
  return {
    check: (model) => model.prefixes > bound,
    async run(model, real) {
      await restorePrefix(real, bound);
      model.prefixes = bound;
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
          (model, real) => executeStep(real, model.charged, index, id),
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
          (model, real) => interruptStep(real, model.charged, index, id),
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
            const rows = await real.pool.list();
            const limit = rows.reduce(
              (earliest, row) =>
                row.terms.expiresAt < earliest ? row.terms.expiresAt : earliest,
              Number.POSITIVE_INFINITY,
            );
            real.clock = Math.max(
              real.clock,
              Math.min(real.clock + step, limit - 1),
            );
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

export { sellerOf };
