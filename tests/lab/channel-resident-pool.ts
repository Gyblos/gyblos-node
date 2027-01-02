import assert from 'node:assert/strict';
import filesystem, { rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { DEVNET_GYBLOS_TREASURY } from '@gyblos/config';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { recountedMeter } from '@gyblos/node/free-meter';
import { sellerLimits } from '@gyblos/node/node-config-limits';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import {
  createBatchBuyer,
  inspectBatchPool,
  inspectBatchSession,
  openBatchBuyerPool,
  retiredLegacyTotal,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import {
  blockTestMeter,
  configureBlockEngine,
} from '../support/batch-block-product';
import { batchOfferFixture } from '../support/batch-iroh-offer';
import { batchLoopback } from '../support/batch-loopback';
import { sessionRig } from '../support/batch-session';
import { endpoint } from '../support/native-fixture';
import { validatorChannel } from './channel-validator';

async function synthetic(cleanup: AsyncDisposableStack, width: number) {
  const rig = await sessionRig({
    maxInFlight: width,
    treasury: DEVNET_GYBLOS_TREASURY,
    depositAtomic: '1000000',
    clock: Date.now,
    productionIdleWindows: true,
  });
  cleanup.defer(() => rm(rig.root, { recursive: true, force: true }));
  cleanup.defer(rig.dispose);
  return rig;
}

async function peers(cleanup: AsyncDisposableStack) {
  const seller = await endpoint(undefined, [SESSION_BLOCKS.windowAlpn]);
  let stop = () => seller.close();
  cleanup.defer(() => stop());
  const caller = await endpoint(undefined, [SESSION_BLOCKS.windowAlpn]);
  cleanup.defer(() => caller.close());
  return {
    seller,
    caller,
    serve(service: ReturnType<typeof createSellerBatchSession>, width: number) {
      const server = serveSellerTransport(
        seller,
        { free: undefined, batchSessions: service },
        {
          relayOnly: false,
          limits: sellerLimits({
            maxConcurrentRequests: width,
            requestsPerMinute: Math.max(120, 2 * (width + 1)),
          }),
        },
      );
      stop = () => server.close();
      return { endpoint: caller, destination: seller.addr() };
    },
  };
}

function observeWrites(
  t: TestContext,
  cleanup: AsyncDisposableStack,
  seller: string,
  lag: number,
) {
  let buyer = '';
  const writes = { buyer: 0, seller: 0 };
  const rename = filesystem.rename;
  const hook = t.mock.method(
    filesystem,
    'rename',
    async (...args: Parameters<typeof rename>) => {
      const side =
        args[1] === seller ? 'seller' : args[1] === buyer ? 'buyer' : undefined;
      if (side && lag) await delay(lag);
      await rename(...args);
      if (side) writes[side]++;
    },
  );
  cleanup.defer(() => {
    hook.mock.restore();
    syncBuiltinESMExports();
  });
  syncBuiltinESMExports();
  return {
    writes,
    setBuyer(path: string) {
      buyer = path;
    },
  };
}

export async function residentPool(
  t: TestContext,
  cleanup: AsyncDisposableStack,
  width: number,
  lag: number,
  meter: typeof blockTestMeter,
) {
  const native = process.env.GYBLOS_LAB_TOKEN
    ? await peers(cleanup)
    : undefined;
  const f = native
    ? await validatorChannel(
        t,
        native.caller.id().toString(),
        native.seller.id().toString(),
        true,
        width,
        { cold: true, timeoutMs: 590000 },
      )
    : await synthetic(cleanup, width);
  const { terms } = f;
  const session = f.seller();
  const offers = await batchOfferFixture(terms, f.owner, Date.now);
  configureBlockEngine(offers);
  offers.live.meter = recountedMeter(meter);
  const readiness = offers.live.readiness;
  let state = readiness();
  offers.live.readiness = () => state;
  const service = createSellerBatchSession({
    session,
    terms,
    offers: () => [offers.live],
    now: Date.now,
    blockTargetTokens: 64,
  });
  const wire = native
    ? native.serve(service, width)
    : await batchLoopback(service, terms, true);
  if ('close' in wire) cleanup.defer(() => wire.close());
  const paths = batchPoolPathsIn({ GYBLOS_HOME: join(f.root, 'portfolio') });
  const inspect = () => inspectBatchPool(paths);
  const journal = observeWrites(t, cleanup, f.sellerOptions.paths.state, lag);
  let creates = 0;
  const policy = {
    depositAtomic: terms.depositAtomic,
    lifetimeMs: terms.expiresAt - Date.now(),
    withdrawDelaySeconds: terms.withdrawDelaySeconds,
  };
  const pool = createBuyerSessionPool({
    endpoint: wire.endpoint,
    destination: () => wire.destination,
    now() {
      const time = Date.now();
      policy.lifetimeMs = terms.expiresAt - time;
      return time;
    },
    policy,
    meter,
    openingSupportsBlocks: true,
    inspect,
    retiredTotals: () => retiredLegacyTotal(paths),
    pool: () =>
      openBatchBuyerPool({
        paths,
        now: Date.now,
        maxInFlight: width,
        totalDepositAtomic: terms.depositAtomic,
        backend: async (child) => ({
          inspect: () => inspectBatchSession(child),
          observe: 'observe' in f ? f.observe : (id) => f.observeAt(child, id),
          create: async (binding) => {
            assert.equal(++creates, 1, 'A second buyer was created');
            assert.ok(
              binding.expiresAt === terms.expiresAt &&
                binding.treasury === terms.treasury,
            );
            journal.setBuyer(child.state);
            return createBatchBuyer({
              ...f.buyerOptions,
              terms: binding,
              paths: child,
            });
          },
        }),
      }),
    unresolved: async () => false,
    verify: async () => {},
  });
  cleanup.defer(() => pool.close());
  return {
    pool,
    offers,
    session,
    inspect,
    writes: journal.writes,
    refresh() {
      state = readiness();
    },
    backend: native ? 'iroh-validator' : 'tcp-synthetic',
    async checkDeposit() {
      assert.equal(creates, 1);
      if ('calls' in f) assert.deepEqual(f.calls, ['deposit']);
      else assert.equal(await f.balance(terms.buyer), 1000000n);
    },
  };
}
