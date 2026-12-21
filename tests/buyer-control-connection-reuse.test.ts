import assert from 'node:assert/strict';
import test from 'node:test';

import { connectFreeControl } from '@gyblos/buyer/control';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import {
  BATCH_SESSION_DEFAULTS,
  BUYER_SESSION_DEFAULT_POLICY,
} from '@gyblos/config/batch-session';
import { SELLER_BADGES } from '@gyblos/core/constants';

import { nativeControlFixture } from './support/native-control';
import { NATIVE_CAPABILITY } from './support/native-runtime';

void test(
  'a second selection with a seller reuses the control connection of the first',
  { skip: NATIVE_CAPABILITY.bindingSkip },
  async (t) => {
    let accepted = 0;
    const run = await nativeControlFixture(1000, (seller) => {
      const acceptNext = seller.acceptNext.bind(seller);
      seller.acceptNext = async () => {
        const incoming = await acceptNext();
        if (incoming) accepted++;
        return incoming;
      };
    });
    t.after(() => run.close());
    const buyer = run.request.params.buyer;
    const {
      buyerNodeId: _node,
      catalogDigest: _digest,
      ...request
    } = run.request.params;
    const config: BuyerSelectionConfig = {
      session: {
        ...BUYER_SESSION_DEFAULT_POLICY,
        withdrawDelaySeconds: BATCH_SESSION_DEFAULTS.withdrawDelaySeconds,
      },
      request: {
        ...request,
        lowestReasoning: null,
        minimumBadge: SELLER_BADGES.DECLARED_USAGE,
        retention: [run.catalog.dataPolicy.retention],
      },
      sellers: [
        {
          owner: run.catalog.owner,
          nodeId: run.catalog.nodeId,
          relayUrl: null,
          directAddresses: run.seller.addr().directAddresses(),
        },
      ],
    };
    const dependencies = {
      connect: (seller: BuyerSelectionConfig['sellers'][number]) =>
        connectFreeControl(
          seller,
          { endpoint: run.buyer, relayOnly: false, buyer },
          run.context.now,
        ),
      buyer,
      stats: new Map(),
      now: run.context.now,
      random: () => 0,
      windowMs: 2000,
      snapshots: createSnapshotCache(),
    };
    assert.equal(
      (await selectVerifiedBuyerQuote(config, dependencies)).ok,
      true,
    );
    const afterFirst = accepted;
    assert.equal(
      (await selectVerifiedBuyerQuote(config, dependencies)).ok,
      true,
    );
    assert.equal(accepted, afterFirst);
  },
);
