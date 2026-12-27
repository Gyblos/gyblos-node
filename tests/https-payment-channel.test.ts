import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { toTelemetryRecord } from '@gyblos/core/telemetry';
import { markRequestDispatch } from '@gyblos/node/request-timing';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { ENGINE_KINDS } from '@gyblos/protocol/constants';
import { verifyOfferV2 } from '@gyblos/protocol/offer-v2';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { SESSION_STOP } from '@gyblos/protocol/session-stop';
import { SESSION_TOP_UP } from '@gyblos/protocol/session-top-up';
import { EXECUTION_ROUTES, TELEMETRY_EVENTS } from '@gyblos/protocol/telemetry';
import {
  createRequestTimer,
  runWithRequestTimer,
} from '@gyblos/runtime/request-timing';

import { batchOfferFixture } from './support/batch-iroh-offer';
import { batchNativeFinancial } from './support/batch-native';
import { withHome } from './support/cut-process';
import { HTTPS_TEST_ORIGIN, peerPair } from './support/https-peer';
import { localTelemetry } from './support/local-telemetry';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@number0/iroh')
      throw new Error('Unexpected native transport');
    return next(name, context);
  },
});
after(() => hooks.deregister());

const services = [
  BATCH_CHANNEL.alpn,
  SESSION_BLOCKS.alpn,
  SESSION_STOP.alpn,
  SESSION_TOP_UP.alpn,
];

void test('a direct HTTPS buyer reuses one LiteSVM deposit for three signed offers then settles without Iroh or a gateway', () =>
  withHome(async (home) => {
    const { sellerAddress } = await import('@gyblos/buyer/free-selection');
    const { serveSellerTransport } =
      await import('@gyblos/node/seller-transport');
    const { createSellerBatchSession } =
      await import('@gyblos/node/batch-seller');
    const { createBuyerBatchSession } =
      await import('@gyblos/node/batch-buyer');
    const pair = await peerPair(home, services);
    const startedAt = Math.floor(Date.now() / 1000) * 1000;
    const now = () => startedAt;
    const rig = await batchNativeFinancial(
      now,
      {
        buyerNodeId: pair.buyer.nodeId,
        sellerNodeId: pair.seller.nodeId,
      },
      { home },
    ).catch(async (error: unknown) => {
      await pair.close();
      throw error;
    });
    try {
      const seller = {
        nodeId: pair.seller.nodeId,
        owner: rig.terms.owner,
        httpsOrigin: HTTPS_TEST_ORIGIN,
        relayUrl: null,
        directAddresses: [],
      };
      const destination = sellerAddress(seller, false);
      assert.equal(destination.httpsOrigin, HTTPS_TEST_ORIGIN);
      assert.throws(() => sellerAddress(seller, true));
      const offers = await batchOfferFixture(rig.terms, rig.owner, now);
      const telemetry = localTelemetry();
      const server = serveSellerTransport(
        pair.server,
        {
          free: undefined,
          batchSessions: createSellerBatchSession({
            telemetry: {
              sink: telemetry.sink,
              engineKind: () => ENGINE_KINDS.OLLAMA,
            },
            session: rig.seller(),
            terms: rig.terms,
            offers: () => [offers.live],
            now,
          }),
        },
        {
          relayOnly: false,
          limits: { transport: TRANSPORT_LIMITS, maxFreeBuyers: 1 },
        },
      );
      const confirmed = new Set<string>();
      const evidence: unknown[] = [];
      const routes: (string | undefined)[] = [];
      const buyer = createBuyerBatchSession({
        terms: rig.terms,
        buyer: rig.buyer,
        endpoint: pair.client,
        transport: {
          beforeExecute: (_request, path) => markRequestDispatch(path),
        },
        destination,
        meter: offers.meter,
        now,
        unresolved: async () => false,
        verify: async (quote) => {
          await verifyOfferV2(quote, {
            owner: seller.owner,
            nodeId: seller.nodeId,
            now: now(),
          });
        },
        observe: rig.observe,
        receipt: (receipt, quote) => {
          evidence.push(receipt);
          confirmed.add(quote.offer.requestId);
        },
      });
      try {
        const before = rig.vm.sends();
        for (const id of [1, 2, 3]) {
          const timer = createRequestTimer();
          const quote = await offers.quote(id);
          const result = await runWithRequestTimer(timer, () =>
            buyer.execute(quote, offers.input),
          );
          routes.push(timer.seal('STEP_OK')?.transport);
          assert.equal(result.text, 'ok!');
          assert.equal(rig.vm.sends(), before + 1);
        }
        assert.equal(offers.generations(), 3);
        assert.equal(confirmed.size, 3);
        assert.equal(rig.seller().snapshot().cumulativeAtomic, '120');
        assert.equal(
          await rig.vm.balance(rig.terms.buyer),
          rig.before.buyer - 1000n,
        );
        const settlement = await buyer.close();
        assert.equal(settlement.chargedAtomic, '120');
        assert.equal(settlement.refundedAtomic, '880');
        assert.equal(
          await rig.vm.balance(rig.terms.buyer),
          rig.before.buyer - 120n,
        );
        assert.equal(rig.seller().snapshot().state, SESSION_STATES.CLOSED);
        assert.deepEqual(routes, ['https', 'https', 'https']);
        const completed = telemetry.events.filter(
          (event) => event.type === TELEMETRY_EVENTS.COMPLETED,
        );
        assert.equal(completed.length, 3);
        for (const event of completed)
          assert.deepEqual(event.path, {
            route: EXECUTION_ROUTES.UNKNOWN,
            routeChanged: false,
          });
        const observed = JSON.stringify([
          evidence,
          telemetry.events.map(toTelemetryRecord),
        ]);
        assert.equal(
          /iroh-direct|https|connect-iroh|127\.0\.0\.1/.test(observed),
          false,
        );
      } finally {
        await buyer.disconnect();
        await buyer.settled();
        await server.close();
      }
    } finally {
      await pair.close();
      await rig.dispose();
    }
  }));
