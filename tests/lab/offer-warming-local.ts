import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import type { parseNodeConfig } from '@gyblos/node/node-config';
import { sellerCapacity } from '@gyblos/node/node-config-limits';
import {
  liveSellerOffer,
  prepareSellerOffers,
} from '@gyblos/node/seller-offers';
import { sellerSettings } from '@gyblos/node/seller-settings';
import type { MemorySnapshot } from '@gyblos/runtime/memory';

export async function warmedOffers(
  t: TestContext,
  config: ReturnType<typeof parseNodeConfig>,
) {
  assert.ok(config.ok, config.ok ? '' : JSON.stringify(config.issues));
  const settings = sellerSettings(config.config, {}, { paidSelling: true });
  const capacity = sellerCapacity(settings.limits, settings.offers.length);
  const snapshot = async (): Promise<MemorySnapshot> => ({
    source: 'linux-memavailable',
    vmAvailableBytes: 8 * 1024 ** 3,
    cgroup: null,
  });
  const { ready, pending } = await prepareSellerOffers(settings, {
    fetch,
    environment: {},
    snapshot,
    record: async () => {},
  });
  assert.equal(pending.length, 0);
  const reads = new Map<string, number | undefined>();
  const offers = [];
  for (const entry of ready) {
    const live = await liveSellerOffer(entry, {
      snapshot,
      capacity,
      cachedInput: {
        record(modelId, usage) {
          reads.set(modelId, usage.cachedTokens);
        },
      },
    });
    t.after(() => live.observation.stop());
    offers.push(live);
  }
  return { offers, reads };
}
