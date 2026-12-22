// Native product selection/reference regression; control signatures are real, execution and finances synthetic.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SellerRefusal } from '@gyblos/buyer/control';
import { selectWinner } from '@gyblos/buyer/free-selection';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import {
  pinnedBusy,
  routeScope,
  sessionRouter,
} from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  BUYER_BUSY_POLICIES,
  BUYER_ROUTING_CODES,
  SELLER_BADGES,
} from '@gyblos/core/constants';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { CONTROL_CODES, P2P_ROLES } from '@gyblos/protocol/constants';
import { ControlError } from '@gyblos/protocol/control-validation';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { batchDeferred } from '../support/batch-deferred';
import { role } from '../support/buyer-init';
import { nativeControlFixture } from '../support/native-control';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

for (const scenario of [
  BUYER_BUSY_POLICIES.REJECT,
  BUYER_BUSY_POLICIES.REROUTE,
  BUYER_BUSY_POLICIES.WAIT,
  CONTROL_CODES.STALE,
  'renewed',
  'invalid',
  'local',
  'cancel',
] as const)
  void test(
    `pinned snapshot BUSY and the fallback price reference: ${scenario}`,
    { skip: NATIVE_CAPABILITY.transportSkip },
    async (t) => {
      const source = await nativeControlFixture();
      t.after(source.close);
      const controller = new AbortController();
      const reason = new Error('caller cancelled');
      const { buyer, buyerNodeId, catalogDigest, ...params } =
        source.request.params;
      const pinnedNodeId = source.catalog.nodeId;
      const reject = scenario === BUYER_BUSY_POLICIES.REJECT;
      const wait = scenario === BUYER_BUSY_POLICIES.WAIT;
      const request = {
        ...params,
        lowestReasoning: null,
        minimumBadge: SELLER_BADGES.DECLARED_USAGE,
        retention: [source.catalog.dataPolicy.retention],
      };
      const prepared = {
        discovery: undefined,
        stats: { rows: new Map(), async save() {} },
        config: {
          request,
          pinnedNodeId,
          routing: parseBuyerRoutingPolicy({
            onBusy: reject || wait ? scenario : BUYER_BUSY_POLICIES.REROUTE,
            allowPinnedFallback: true,
            allowHigherPriceFallback: true,
          }),
          sellers: [
            {
              owner: source.catalog.owner,
              nodeId: pinnedNodeId,
              directAddresses: source.seller.addr().directAddresses(),
              relayUrl: null,
            },
          ],
        },
      };
      const now = source.context.now();
      if (scenario === 'renewed') t.mock.method(Date, 'now', () => now);
      const renewed = await signPublicV2(
        { ...source.catalog, sequence: source.catalog.sequence + 1 },
        source.nodeSigner,
      );
      let reads = 0;
      t.mock.method(source.context, 'now', () => {
        reads++;
        if (reads === 3 && scenario === 'cancel') controller.abort(reason);
        if (reads === 3 && scenario === CONTROL_CODES.STALE)
          throw new ControlError(CONTROL_CODES.STALE);
        if (reads >= 3 && scenario === 'renewed') return now;
        throw new ControlError(
          reads === 3 && scenario === 'invalid'
            ? CONTROL_CODES.INVALID
            : CONTROL_CODES.BUSY,
        );
      });
      let dials = 0;
      let closes = 0;
      const connect = source.buyer.connect.bind(source.buyer);
      const local = new ControlError(CONTROL_CODES.BUSY);
      source.buyer.connect = async (...args) => {
        const connection = await connect(...args);
        dials++;
        if (dials === 2 && scenario === 'local')
          connection.openBi = async () => {
            throw local;
          };
        if (dials === 2 && scenario === 'renewed') {
          const openBi = connection.openBi.bind(connection);
          let streams = 0;
          connection.openBi = () => {
            if (++streams === 2) source.context.catalog = renewed;
            return openBi();
          };
        }
        const close = connection.close.bind(connection);
        connection.close = (...args) => {
          closes++;
          return close(...args);
        };
        return connection;
      };
      const router = sessionRouter(
        {
          prepared,
          endpoint: source.buyer,
          relayOnly: false,
          role: {
            ...role(),
            role: P2P_ROLES.BUYER,
            buyer,
            nodeId: buyerNodeId,
          },
          dependencies: {
            select: async () => assert.fail(),
            execute: async () => assert.fail(),
          },
        },
        async () => false,
      );
      t.after(() => router.close());
      let selections = 0;
      const prices = { ...request.priceCeilings };
      const operation = router.execute(
        {
          select: async (excluded, signal, route) => {
            selections++;
            assert.equal(route.pinnedNodeId, pinnedNodeId);
            assert.equal(excluded.size, 0);
            assert.deepEqual(route.priceCeilings, prices);
            if (selections === 2) {
              assert.equal(route.waitingFor, pinnedNodeId);
              controller.abort(reason);
              throw reason;
            }
            return selectWinner(
              prepared,
              {
                endpoint: source.buyer,
                relayOnly: false,
                buyer,
                onPinnedBusy: pinnedBusy,
              },
              excluded,
              signal,
              request,
              route,
            );
          },
          free: async () => assert.fail(),
          paid: async () => assert.fail(),
        },
        AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        routeScope(request),
      );
      if (reject)
        await assert.rejects(operation, { code: BUYER_ROUTING_CODES.BUSY });
      else if (scenario === 'invalid')
        await assert.rejects(
          operation,
          (error) =>
            error instanceof SellerRefusal &&
            error.code === CONTROL_CODES.INVALID,
        );
      else
        await assert.rejects(
          operation,
          (error) => error === (scenario === 'local' ? local : reason),
        );
      assert.equal(
        selections,
        scenario === BUYER_BUSY_POLICIES.REROUTE ||
          wait ||
          scenario === CONTROL_CODES.STALE ||
          scenario === 'renewed'
          ? 2
          : 1,
      );
      if (scenario !== 'renewed')
        assert.equal(reads, reject || wait || scenario === 'local' ? 2 : 3);
      assert.equal(dials, reject || wait ? 1 : 2);
      assert.equal(closes, dials);
    },
  );

void test(
  'actual product catalog-reference fallback routes a protected-priced pin to B only after explicit permission',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const a = await nativeControlFixture();
    const b = await nativeControlFixture();
    t.mock.method(Date, 'now', a.context.now);
    const finish = batchDeferred<void>();
    const entered = batchDeferred<void>();
    let router: ReturnType<typeof sessionRouter> | undefined;
    try {
      const { buyer, buyerNodeId, catalogDigest, ...request } =
        a.request.params;
      const prepared = {
        discovery: undefined,
        config: {
          request: {
            ...request,
            lowestReasoning: null,
            minimumBadge: SELLER_BADGES.DECLARED_USAGE,
            retention: [a.catalog.dataPolicy.retention],
          },
          pinnedNodeId: a.catalog.nodeId,
          routing: parseBuyerRoutingPolicy({ allowPinnedFallback: true }),
          sellers: [a, b].map((source) => ({
            owner: source.catalog.owner,
            nodeId: source.catalog.nodeId,
            directAddresses: source.seller.addr().directAddresses(),
            relayUrl: null,
          })),
        } satisfies BuyerSelectionConfig,
        stats: { rows: new Map(), async save() {} },
      };
      const context = {
        prepared,
        endpoint: a.buyer,
        relayOnly: false,
        role: { role: P2P_ROLES.BUYER, buyer },
      };
      router = sessionRouter(
        context as unknown as Parameters<typeof sessionRouter>[0],
        async () => false,
      );
      const ports: BuyerRoutePorts<string> = {
        select: (excluded, signal, route) =>
          selectWinner(
            prepared,
            {
              endpoint: a.buyer,
              relayOnly: false,
              buyer,
              onPinnedBusy: pinnedBusy,
            },
            excluded,
            signal,
            { ...prepared.config.request, priceCeilings: route.priceCeilings },
            route,
          ),
        free: async () => assert.fail('Priced quotes must use the paid port'),
        paid: async (winner) => {
          if (winner.nodeId === a.catalog.nodeId) {
            entered.resolve();
            await finish.promise;
          }
          return winner.nodeId;
        },
      };
      const first = router.execute(
        ports,
        AbortSignal.timeout(5000),
        routeScope(prepared.config.request),
      );
      await entered.promise;
      try {
        const second = await router.execute(
          ports,
          AbortSignal.timeout(5000),
          routeScope(prepared.config.request),
        );
        assert.equal(second.result, b.catalog.nodeId);
        assert.equal(second.kind, 'paid');
      } finally {
        finish.resolve();
        await first;
      }
    } finally {
      finish.resolve();
      await router?.close();
      await a.close();
      await b.close();
    }
  },
);
