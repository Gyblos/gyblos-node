import assert from 'node:assert/strict';
import test from 'node:test';

import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';

import { selectionFixture } from './support/buyer-selection';

void test('a dial left before the race when the caller cancels is closed before the selection returns', async () => {
  const run = await selectionFixture();
  try {
    const snapshots = createSnapshotCache();
    const client = run.client;
    let opened = 0;
    let closed = 0;
    const connect = async () => {
      opened++;
      return {
        getCatalog: (...args: Parameters<typeof client.getCatalog>) =>
          client.getCatalog(...args),
        getPresence: (...args: Parameters<typeof client.getPresence>) =>
          client.getPresence(...args),
        requestOffer: (...args: Parameters<typeof client.requestOffer>) =>
          client.requestOffer(...args),
        useCatalog: (...args: Parameters<typeof client.useCatalog>) =>
          client.useCatalog(...args),
        close: async () => {
          closed++;
        },
      };
    };
    const dependencies = { ...run.dependencies, snapshots, connect };
    const first = await selectVerifiedBuyerQuote(run.config, {
      ...dependencies,
      stats: new Map(),
    });
    assert.equal(first.ok, true);
    opened = 0;
    closed = 0;
    const controller = new AbortController();
    const question = {
      maxTokens: 64,
      inputTokens: () => {
        controller.abort();
        return new Promise<number>(() => {});
      },
    };
    await selectVerifiedBuyerQuote(
      { ...run.config, question },
      { ...dependencies, stats: new Map() },
      controller.signal,
    ).catch(() => undefined);
    assert.equal(opened, 1);
    assert.equal(closed, 1);
  } finally {
    await run.wire.close();
  }
});
