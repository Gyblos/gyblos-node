// Two synthetic sellers share one buyer and asset; each backend owns its own journal and observation.
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { DEVNET_GYBLOS_TREASURY } from '@gyblos/config';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import {
  createBatchBuyer,
  inspectBatchPool,
  inspectBatchSession,
  openBatchBuyerPool,
  renewBatchSession,
  retiredLegacyTotal,
  type BatchBuyerBackend,
  type BatchPoolOptions,
} from '@gyblos/payments-upto/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { batchOfferFixture } from './batch-iroh-offer';
import { batchLoopback } from './batch-loopback';
import { sessionRig } from './batch-session';

export async function multisellerSession(
  nodes = {
    buyerNodeId: '12'.repeat(32),
    sellers: ['34'.repeat(32), '56'.repeat(32)],
  },
  totalDepositAtomic: string | null = '20000',
  depositAtomic = '10000',
  fund?: BatchPoolOptions['fund'],
  wallet?: string | BatchBuyerBackend['availableBalance'],
  maxInFlight?: number,
) {
  const a = await sessionRig({
    maxInFlight,
    depositAtomic,
    buyerNodeId: nodes.buyerNodeId,
    sellerNodeId: nodes.sellers[0]!,
    transaction: 'syntheticConfirmedClose',
    treasury: DEVNET_GYBLOS_TREASURY,
  });
  const others = await Promise.all(
    nodes.sellers.slice(1).map((sellerNodeId) =>
      sessionRig({
        maxInFlight,
        depositAtomic,
        buyerNodeId: a.terms.buyerNodeId,
        sellerNodeId,
        transaction: 'syntheticConfirmedClose',
        treasury: DEVNET_GYBLOS_TREASURY,
        payer: a.buyerOptions.payer,
        mint: a.terms.mint,
      }),
    ),
  );
  const b = others[0]!;
  const rigs = [a, ...others];
  const rigOf = (sellerNodeId: string) =>
    rigs.find((rig) => rig.terms.sellerNodeId === sellerNodeId) ?? b;
  const offers = await Promise.all(
    rigs.map((rig) =>
      batchOfferFixture(rig.terms, rig.owner, rig.now, maxInFlight),
    ),
  );
  const paths = batchPoolPathsIn({ GYBLOS_HOME: join(a.root, 'multi') });
  let prepared = 0;
  let stalled: string | undefined;
  const observations = new Map<string, number>();
  const pool = (total = totalDepositAtomic) =>
    openBatchBuyerPool({
      maxInFlight,
      paths,
      ...(total !== null && { totalDepositAtomic: total }),
      ...(fund && { fund }),
      now: a.now,
      backend: async (child) => {
        let sellerId = '';
        return {
          inspect: () => inspectBatchSession(child),
          availableBalance:
            typeof wallet === 'string' ? async () => wallet : wallet,
          create: async (terms) => {
            prepared++;
            sellerId = terms.sellerNodeId;
            const pending = (await inspectBatchPool(paths)).find(
              (entry) => entry.terms.sellerNodeId === sellerId,
            );
            if (pending?.stored?.snapshot.channelId === '')
              assert.equal(
                pending?.uncertain,
                true,
                'durable intent precedes financial construction',
              );
            return createBatchBuyer({
              ...a.buyerOptions,
              maxInFlight: pending?.stored?.blockWindow,
              terms,
              paths: child,
            });
          },
          renew: (
            expectedChannelId,
            terms,
            switchSeller,
            retire,
            pooled,
            width,
          ) =>
            switchSeller
              ? Promise.reject(new PaymentSessionError(SESSION_CODES.BINDING))
              : renewBatchSession({
                  paths: child,
                  expectedChannelId,
                  terms,
                  retire,
                  pooled,
                  maxInFlight: width,
                  now: a.now,
                  observe: (id) =>
                    rigOf(terms.sellerNodeId).observeAt(child, id),
                }),
          observe: (id) => {
            observations.set(sellerId, (observations.get(sellerId) ?? 0) + 1);
            if (stalled === sellerId) return new Promise(() => {});
            return rigOf(sellerId).sellerOptions.observe(id);
          },
        };
      },
    });
  return {
    a,
    b,
    rigs,
    offers,
    paths,
    prepared: () => prepared,
    observations,
    stall: (nodeId: string | undefined) => {
      stalled = nodeId;
    },
    options: {
      policy: {
        depositAtomic,
        lifetimeMs: 3600000,
        withdrawDelaySeconds: 900,
      },
      inspect: () => inspectBatchPool(paths),
      retiredTotals: () => retiredLegacyTotal(paths),
      pool,
      now: a.now,
      meter: offers[0]!.meter,
      unresolved: async () => false,
      verify: async () => {},
    },
    async close() {
      for (const rig of rigs) await rig.dispose();
    },
  };
}

export async function multisellerLoopback(
  totalDepositAtomic: string | null = '20000',
  depositAtomic?: string,
  fund?: BatchPoolOptions['fund'],
  nodes?: Parameters<typeof multisellerSession>[0],
  wallet?: Parameters<typeof multisellerSession>[4],
  blocks = false,
  maxInFlight?: number,
  blockTargetTokens = 2,
) {
  const fixture = await multisellerSession(
    nodes,
    totalDepositAtomic,
    depositAtomic,
    fund,
    wallet,
    maxInFlight,
  );
  const services = fixture.rigs.map((rig, index) =>
    createSellerBatchSession({
      session: rig.seller(),
      terms: rig.terms,
      offers: () => [fixture.offers[index]!.live],
      now: rig.now,
      ...(blocks && { blockTargetTokens }),
    }),
  );
  const wires = await Promise.all(
    fixture.rigs.map((rig, index) =>
      batchLoopback(services[index]!, rig.terms, blocks),
    ),
  );
  const wireOf = (sellerNodeId: string) =>
    wires[
      fixture.rigs.findIndex((rig) => rig.terms.sellerNodeId === sellerNodeId)
    ] ?? wires[1]!;
  return {
    ...fixture,
    services,
    options: {
      ...fixture.options,
      endpoint: {
        id: wires[0]!.endpoint.id,
        connect: (
          destination: (typeof wires)[0]['destination'],
          alpn: Parameters<(typeof wires)[0]['endpoint']['connect']>[1],
        ) =>
          wireOf(destination.id().toString()).endpoint.connect(
            destination,
            alpn,
          ),
      },
      destination: (terms: typeof fixture.a.terms) =>
        wireOf(terms.sellerNodeId).destination,
    },
    settled: () => Promise.all(wires.map((wire) => wire.settled())),
    reset: () => {
      for (const wire of wires) wire.reset();
    },
    async close() {
      for (const wire of wires) await wire.close();
      await fixture.close();
    },
  };
}
