import assert from 'node:assert/strict';
import { test } from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';

import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { sellerLimits } from '@gyblos/node/node-config-limits';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import {
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';

void test(
  'one seller serves whole, sequential and window buyers with independent signed profiles and deposits',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    await using resources = new AsyncDisposableStack();
    const protocols = [
      BATCH_CHANNEL.alpn,
      SESSION_BLOCKS.alpn,
      SESSION_BLOCKS.windowAlpn,
    ];
    const seller = await endpoint(undefined, protocols);
    let stop = () => seller.close();
    resources.defer(() => stop());
    const owner = await generateKeyPairSigner();
    const authorizer = await generateKeyPairSigner();
    const common = {
      owner,
      authorizer,
      sellerNodeId: seller.id().toString(),
      feePayer: (await generateKeyPairSigner()).address,
      treasury: (await generateKeyPairSigner()).address,
      mint: (await generateKeyPairSigner()).address,
      depositAtomic: '10000',
    };
    const clients = [];
    for (const protocol of protocols) {
      const caller = await endpoint(undefined, [protocol]);
      resources.defer(() => caller.close());
      const width = protocol === SESSION_BLOCKS.windowAlpn ? 2 : undefined;
      const rig = await sessionRig({
        ...common,
        buyerNodeId: caller.id().toString(),
        maxInFlight: width,
      });
      resources.defer(() => rig.dispose());
      const offers = await batchOfferFixture(rig.terms, owner, rig.now, width);
      configureBlockEngine(offers);
      clients.push({ rig, offers, caller, protocol, width });
    }
    const first = clients[0]!;
    const index = new Map(
      clients.map(({ rig }) => [rig.terms.buyerNodeId, rig]),
    );
    const host = await startSellerSessionHost({
      registry: {
        list: async () => [],
        permits: async (peer) => index.has(peer),
        backend(peer) {
          const rig = index.get(peer);
          assert.ok(rig);
          return {
            inspect: () => inspectBatchSession(rig.sellerOptions.paths),
            async create(_, payload, window) {
              if (payload) assert.equal(window, rig.sellerOptions.maxInFlight);
              return rig.seller();
            },
          };
        },
        async dispose() {},
      },
      description: first.rig.terms,
      owner: owner.address,
      nodeId: common.sellerNodeId,
      maxOperations: 4,
      blockWindow: 4,
      offers: () => [first.offers.live],
      now: first.rig.now,
      blockTargetTokens: 2,
    });
    resources.defer(() => host.close());
    const server = serveSellerTransport(
      seller,
      { free: undefined, batchSessions: host.service },
      { relayOnly: false, limits: sellerLimits({ maxConcurrentRequests: 4 }) },
    );
    stop = () => server.close();
    const identities = new Set<string>();
    for (const { rig, offers, caller, protocol, width } of clients) {
      const buyer = createBuyerBatchSession({
        endpoint: caller,
        destination: seller.addr(),
        terms: rig.terms,
        buyer: rig.buyer,
        meter:
          protocol === BATCH_CHANNEL.alpn
            ? { ...blockTestMeter, stablePrefix: undefined }
            : blockTestMeter,
        now: rig.now,
        unresolved: async () => false,
        verify: async () => {},
        observe: rig.sellerOptions.observe,
        openingQuote: await offers.quote(0),
      });
      resources.defer(async () => {
        await buyer.disconnect();
        await buyer.settled();
      });
      const peer = rig.terms.buyerNodeId;
      for (const id of [1, 2]) {
        const result = await within(
          buyer.execute(await offers.quote(id), offers.input, t.signal),
          12000,
        );
        assert.equal(result.usage.outputTokens, 8);
        const current = rig.seller().snapshot();
        assert.equal(current.reservedAtomic, '0');
        assert.equal(current.cumulativeAtomic, String(id * 80));
        assert.ok(current.channelId);
        identities.add(current.channelId);
        assert.equal(
          await host.service.sessionWindow?.(peer, current.channelId),
          !!width,
        );
        assert.equal(
          await host.service.sessionWindow?.(peer, 'ff'.repeat(32)),
          undefined,
        );
      }
      assert.deepEqual(rig.calls, ['deposit']);
    }
    assert.equal(identities.size, 3);
    assert.equal(first.offers.generations(), 6);
  },
);
