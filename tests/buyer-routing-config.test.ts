// Routing settings reuse the shared parser; ordinary selection behavior remains compatible.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SellerRefusal } from '@gyblos/buyer/control';
import { selectBusyAwareBuyerQuote } from '@gyblos/buyer/selection-busy';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-routing';
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import { ControlError } from '@gyblos/protocol/control-validation';

import { selectionFixture } from './support/buyer-selection';

for (const method of ['getCatalog', 'getPresence'] as const)
  void test(`a pinned seller answering BUSY twice on ${method} enters the wait queue before execution`, async (t) => {
    const host = await selectionFixture(true);
    t.after(host.wire.close);
    const pinnedNodeId = host.catalog.nodeId;
    const router = createBuyerRouter({
      policy: parseBuyerRoutingPolicy({ onBusy: BUYER_BUSY_POLICIES.WAIT }),
      pinnedNodeId,
      priceCeilings: host.config.request.priceCeilings,
      unresolved: async () => false,
      reference: async () => assert.fail(),
      now: host.context.now,
    });
    t.after(() => router.close());
    const read = t.mock.method(host.client, method);
    const busy = async () => {
      throw new SellerRefusal(CONTROL_CODES.BUSY);
    };
    read.mock.mockImplementationOnce(busy, 0);
    read.mock.mockImplementationOnce(busy, 1);
    const waiting: boolean[] = [];
    const executions: string[] = [];
    const result = await router.execute(
      {
        sellerWait: (value) => waiting.push(value),
        select: async (_excluded, signal, route) => {
          assert.equal(route.pinnedNodeId, pinnedNodeId);
          const decision = await selectBusyAwareBuyerQuote(
            { ...host.config, pinnedNodeId },
            {
              ...host.dependencies,
              onPinnedBusy: (nodeId) => {
                throw new UnsentSellerBusyError(nodeId, true);
              },
            },
            signal,
          );
          assert.ok(decision.ok);
          return {
            nodeId: decision.winner.candidate.nodeId,
            quote: decision.winner.quote,
          };
        },
        free: async (winner) => {
          executions.push(winner.nodeId);
          return winner.nodeId;
        },
        paid: async () => assert.fail(),
      },
      AbortSignal.timeout(15000),
    );
    assert.deepEqual(waiting, [true, false]);
    assert.deepEqual(executions, [pinnedNodeId]);
    assert.equal(result.result, pinnedNodeId);
    assert.equal(read.mock.callCount(), 3);
    assert.equal(host.dependencies.stats.get(pinnedNodeId)?.failures, 0);
  });

void test('a non-busy retry failure does not send the pinned seller to the wait queue', async (t) => {
  const host = await selectionFixture(true);
  t.after(host.wire.close);
  const pinnedNodeId = host.catalog.nodeId;
  const read = t.mock.method(host.client, 'getCatalog', async () => {
    throw new SellerRefusal(CONTROL_CODES.INVALID);
  });
  read.mock.mockImplementationOnce(async () => {
    throw new SellerRefusal(CONTROL_CODES.BUSY);
  });
  const result = await selectBusyAwareBuyerQuote(
    { ...host.config, pinnedNodeId },
    {
      ...host.dependencies,
      onPinnedBusy: () => assert.fail(),
    },
  );
  assert.equal(result.ok, false);
  assert.equal(read.mock.callCount(), 2);
  assert.equal(host.dependencies.stats.get(pinnedNodeId)?.failures, 1);
});

void test('buyer config accepts the shared explicit routing settings and rejects unknown fields', async (t) => {
  const host = await selectionFixture();
  t.after(host.wire.close);
  const routing = parseBuyerRoutingPolicy({ allowPinnedFallback: true });
  assert.deepEqual(
    parseBuyerSelectionConfig({ ...host.config, routing }).routing,
    routing,
  );
  assert.throws(() =>
    parseBuyerSelectionConfig({
      ...host.config,
      routing: { ...routing, unexpected: true },
    }),
  );
});
void test('an explicitly requested pinned-busy result is identified before the prompt without changing ordinary selection', async (t) => {
  const host = await selectionFixture();
  t.after(host.wire.close);
  const config = { ...host.config, pinnedNodeId: host.catalog.nodeId };
  const dependencies = {
    ...host.dependencies,
    connect: async () => ({
      ...host.client,
      getCatalog: host.client.getCatalog.bind(host.client),
      getPresence: host.client.getPresence.bind(host.client),
      close: host.client.close.bind(host.client),
      requestOffer: async () => {
        throw new ControlError(CONTROL_CODES.BUSY);
      },
    }),
    onPinnedBusy: (nodeId: string): never => {
      throw new UnsentSellerBusyError(nodeId);
    },
  };
  await assert.rejects(
    selectBusyAwareBuyerQuote(config, dependencies, AbortSignal.timeout(3000)),
    { name: 'UnsentSellerBusyError', nodeId: host.catalog.nodeId },
  );
});
