import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BUYER_SELECTION,
  BUYER_SELECTION_CODES,
} from '@gyblos/buyer/constants';
import { raceControlOffers } from '@gyblos/buyer/offer-race';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import type { LocalSellerStats } from '@gyblos/buyer/selection-stats';
import type { SellerCandidate } from '@gyblos/core/seller-selection';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';

import { selectionFixture } from './support/buyer-selection';

const SLOW_QUOTE_MS = 1000;
const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

void test('by default a quote that takes one second still wins the race', async () => {
  const candidate: SellerCandidate = {
    nodeId: 'slow',
    owner: 'slow',
    listing: {} as SellerCandidate['listing'],
    reasoning: REASONING_LEVELS.OFF,
    downgrade: false,
    exploration: false,
    sticky: false,
    free: true,
    openChannel: false,
  };
  const quote = { offer: {}, signature: '' } as SignedOfferV2;
  const winner = await raceControlOffers([candidate], async () => {
    await delay(SLOW_QUOTE_MS);
    return quote;
  });
  assert.equal(winner?.candidate.nodeId, 'slow');
  assert.ok(BUYER_SELECTION.windowMs >= 3000);
});

void test('the buyer config accepts quote_window_ms only as an integer within bounds', async () => {
  const run = await selectionFixture();
  try {
    const base = JSON.parse(JSON.stringify(run.config)) as Record<
      string,
      unknown
    >;
    assert.equal('quoteWindowMs' in parseBuyerSelectionConfig(base), false);
    for (const value of [
      BUYER_SELECTION.minWindowMs,
      5000,
      BUYER_SELECTION.maxWindowMs,
    ])
      assert.equal(
        parseBuyerSelectionConfig({ ...base, quoteWindowMs: value })
          .quoteWindowMs,
        value,
      );
    for (const value of [
      0,
      BUYER_SELECTION.minWindowMs - 1,
      BUYER_SELECTION.maxWindowMs + 1,
      1500.5,
      '3000',
      null,
    ])
      assert.throws(
        () => parseBuyerSelectionConfig({ ...base, quoteWindowMs: value }),
        { code: BUYER_SELECTION_CODES.INVALID },
        String(value),
      );
  } finally {
    await run.wire.close();
  }
});

void test('the configured quote window decides whether a slow seller can answer', async () => {
  const run = await selectionFixture();
  try {
    const { windowMs: _default, ...dependencies } = run.dependencies;
    // Every quote from this seller arrives after SLOW_QUOTE_MS.
    const requestOffer = run.client.requestOffer.bind(run.client);
    run.client.requestOffer = async (...args) => {
      await delay(SLOW_QUOTE_MS);
      return requestOffer(...args);
    };
    const select = (quoteWindowMs: number) =>
      selectVerifiedBuyerQuote(
        { ...run.config, quoteWindowMs },
        {
          ...dependencies,
          stats: new Map(),
          connect: async () => run.client,
        },
      );
    assert.deepEqual(await select(BUYER_SELECTION.minWindowMs), {
      ok: false,
      code: BUYER_SELECTION_CODES.NO_OFFER,
    });
    assert.equal((await select(2 * SLOW_QUOTE_MS + 1000)).ok, true);
  } finally {
    await run.wire.close();
  }
});

void test('the longest quote window stays well inside a quote lifetime', async () => {
  const { CONTROL_LIMITS } = await import('@gyblos/protocol/constants');
  assert.ok(BUYER_SELECTION.maxWindowMs <= CONTROL_LIMITS.quoteLifetimeMs / 3);
});

void test('a seller that never answers before the window closes is cooled down', async () => {
  const run = await selectionFixture();
  try {
    const { windowMs: _default, ...dependencies } = run.dependencies;
    // This seller accepts the query and never answers it.
    run.client.requestOffer = (_params, signal) =>
      new Promise((_resolve, reject) =>
        signal?.addEventListener(
          'abort',
          () => reject(new Error('synthetic abort')),
          { once: true },
        ),
      );
    const stats = new Map<string, LocalSellerStats>();
    assert.deepEqual(
      await selectVerifiedBuyerQuote(
        { ...run.config, quoteWindowMs: BUYER_SELECTION.minWindowMs },
        { ...dependencies, stats, connect: async () => run.client },
      ),
      { ok: false, code: BUYER_SELECTION_CODES.NO_OFFER },
    );
    const row = stats.get(run.config.sellers[0]!.nodeId);
    assert.equal(row?.failures, 1);
    assert.ok(row?.cooldownUntil);
  } finally {
    await run.wire.close();
  }
});

void test('counting a question input does not spend the quote window', async () => {
  const run = await selectionFixture();
  try {
    const { windowMs: _default, ...dependencies } = run.dependencies;
    const question = {
      maxTokens: 64,
      inputTokens: async () => {
        await delay(1500);
        return 5;
      },
    };
    assert.equal(
      (
        await selectVerifiedBuyerQuote(
          {
            ...run.config,
            quoteWindowMs: 500,
            question,
          },
          {
            ...dependencies,
            stats: new Map(),
            connect: async () => run.client,
          },
        )
      ).ok,
      true,
    );
  } finally {
    await run.wire.close();
  }
});

void test('counting a question input does not spend the selection race', async () => {
  const run = await selectionFixture();
  try {
    const question = {
      maxTokens: 64,
      inputTokens: async () => {
        await delay(2700);
        return 5;
      },
    };
    assert.equal(
      (
        await selectVerifiedBuyerQuote(
          { ...run.config, quoteWindowMs: 2000, question },
          {
            ...run.dependencies,
            snapshotMs: 500,
            stats: new Map(),
            connect: async () => run.client,
          },
        )
      ).ok,
      true,
    );
  } finally {
    await run.wire.close();
  }
});

void test('a question whose count fails is counted once, not again inside the race', async () => {
  const run = await selectionFixture();
  try {
    let calls = 0;
    const question = {
      maxTokens: 64,
      inputTokens: () => {
        calls += 1;
        return Promise.reject(new Error('synthetic tokenizer failure'));
      },
    };
    const result = await selectVerifiedBuyerQuote(
      { ...run.config, question },
      {
        ...run.dependencies,
        stats: new Map(),
        connect: async () => run.client,
      },
    );
    assert.equal(result.ok, true);
    assert.equal(calls, 1);
    assert.equal(
      result.ok && result.winner.quote.offer.maxAtomic,
      run.config.request.maxAtomic,
    );
  } finally {
    await run.wire.close();
  }
});

void test('a count that never settles ends with the caller signal', async () => {
  const run = await selectionFixture();
  try {
    const controller = new AbortController();
    const question = {
      maxTokens: 64,
      inputTokens: () => new Promise<number>(() => {}),
    };
    const started = Date.now();
    setTimeout(() => controller.abort(), 100);
    const outcome = await Promise.race([
      selectVerifiedBuyerQuote(
        { ...run.config, question },
        {
          ...run.dependencies,
          stats: new Map(),
          connect: async () => run.client,
        },
        controller.signal,
      ).then(
        () => 'settled' as const,
        () => 'settled' as const,
      ),
      delay(3000).then(() => 'hung' as const),
    ]);
    assert.equal(outcome, 'settled');
    assert.ok(Date.now() - started < 2000);
  } finally {
    await run.wire.close();
  }
});

void test('a selection whose candidates need no count does not wait for one', async () => {
  const run = await selectionFixture(true);
  try {
    const question = {
      maxTokens: 64,
      inputTokens: () => new Promise<number>(() => {}),
    };
    const outcome = await Promise.race([
      selectVerifiedBuyerQuote(
        { ...run.config, question },
        {
          ...run.dependencies,
          stats: new Map(),
          connect: async () => run.client,
        },
      ).then(
        (result) => (result.ok ? 'quoted' : 'refused'),
        () => 'refused',
      ),
      delay(3000).then(() => 'hung'),
    ]);
    assert.equal(outcome, 'quoted');
  } finally {
    await run.wire.close();
  }
});
