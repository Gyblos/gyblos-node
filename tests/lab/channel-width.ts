import assert from 'node:assert/strict';
import filesystem, { stat } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';

import {
  blockTestMeter,
  configureBlockEngine,
} from '../support/batch-block-product';
import { batchDeferred } from '../support/batch-deferred';
import { multisellerLoopback } from '../support/multiseller-session';

void test(
  'C03 one signed window admits 33 paid calls before the first token',
  { timeout: 120000 },
  async (t) => {
    const width = 33;
    const f = await multisellerLoopback(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      width,
    );
    const offers = f.offers[0]!;
    configureBlockEngine(offers);
    const engine = offers.live.engine;
    const generate = engine.generate.bind(engine);
    const full = batchDeferred<void>();
    const release = batchDeferred<void>();
    let entered = 0;
    let peak = 0;
    let started = 0;
    let sellerWrites = 0;
    let sellerBytes = 0;
    let checkpoints = 0;
    const rename = filesystem.rename;
    t.mock.method(
      filesystem,
      'rename',
      async (...args: Parameters<typeof rename>) => {
        if (started && args[1] === f.a.sellerOptions.paths.state) {
          sellerBytes += (await stat(args[0])).size;
          sellerWrites++;
        }
        return rename(...args);
      },
    );
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
    const arrived: number[] = [];
    const waits: number[] = [];
    const session = f.a.seller();
    const checkpoint = session.checkpoint.bind(session);
    session.checkpoint = async (intent) => {
      checkpoints++;
      if (intent.terminal) {
        const ready = arrived.shift();
        assert.ok(ready !== undefined);
        waits.push(performance.now() - ready);
      }
      return checkpoint(intent);
    };
    engine.generate = async (input) => {
      if (++entered === width) full.resolve();
      await release.promise;
      const result = await generate(input);
      arrived.push(performance.now());
      peak = Math.max(peak, arrived.length);
      return result;
    };
    const pool = createBuyerSessionPool({
      ...f.options,
      meter: blockTestMeter,
      openingSupportsBlocks: true,
    });
    t.after(async () => {
      release.resolve();
      await pool.close();
      await f.close();
    });
    const quotes = await Promise.all(
      Array.from({ length: width }, (_, i) =>
        offers.quote(i + 1, { blockWindow: width }),
      ),
    );
    const all = Promise.allSettled(
      quotes.map((q) => pool.execute(q, offers.input, t.signal, undefined)),
    );
    try {
      await Promise.race([
        full.promise,
        all,
        new Promise<void>((resolve) => setTimeout(resolve, 30000).unref()),
      ]);
      assert.equal(entered, width);
    } finally {
      started = performance.now();
      release.resolve();
      await all;
    }
    for (const result of await all) assert.equal(result.status, 'fulfilled');
    const elapsed = performance.now() - started;
    assert.equal(arrived.length, 0);
    assert.equal(waits.length, width);
    assert.ok(peak > 0 && peak <= width);
    assert.equal(sellerWrites, 2 * checkpoints);
    assert.ok(sellerBytes > 0);
    waits.sort((a, b) => a - b);
    t.diagnostic(
      JSON.stringify({
        terminals: waits.length,
        checkpoints,
        sellerWrites,
        sellerBytes,
        peakFinishedAwaitingCheckpoint: peak,
        fromReleasePerSecond: (width * 1000) / elapsed,
        fifoWaitMs: { p50: waits[16], p95: waits[31], p99: waits[32] },
      }),
    );
    assert.equal(session.snapshot().cumulativeAtomic, '2640');
    assert.deepEqual(f.a.calls, ['deposit']);
  },
);
