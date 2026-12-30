import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GenerationSlots } from '@gyblos/core/generation-slots';
import { observeControlReadiness } from '@gyblos/node/control-readiness';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { sellerCapacity } from '@gyblos/node/node-config-limits';
import { sellerSettings } from '@gyblos/node/seller-settings';

import { batchDeferred } from '../support/batch-deferred';
import { BASE, FREE_SELLER_OFFER } from '../support/node-config-fixtures';
import { paidAcceptanceEngine } from '../support/paid-acceptance-engine';
import { localEngine } from './channel-engines';

void test(
  'C03 configured seller dispatch bounds real engine calls across repeated bursts',
  { timeout: 150000 },
  async (t) => {
    const native = await localEngine(t, false);
    for (const n of [undefined, 1, 2, 8, 16, 32, 128, 200, 500]) {
      const config = parseNodeConfig(
        BASE +
          FREE_SELLER_OFFER +
          (n ? '[limits]\nmax_concurrent_requests = ' + n + '\n' : ''),
      );
      assert.ok(config.ok);
      const limit = n ?? 1;
      const capacity = sellerCapacity(sellerSettings(config.config, {}).limits);
      const engine =
        limit <= 16 ? native : paidAcceptanceEngine().create().engine;
      assert.equal(capacity.perOffer, limit);
      let active = 0;
      let peak = 0;
      let calls = 0;
      let full = batchDeferred<void>();
      let release = batchDeferred<void>();
      const live = observeControlReadiness(
        {
          describe: () => engine.describe(),
          capabilities: () => engine.capabilities(),
          async generate(input) {
            calls++;
            active++;
            peak = Math.max(peak, active);
            if (active === limit) full.resolve();
            try {
              const result = await engine.generate(input);
              await release.promise;
              return result;
            } finally {
              active--;
            }
          },
        },
        Date.now() + 150000,
        Date.now,
        undefined,
        {
          perOffer: capacity.perOffer,
          slots: capacity.slots ?? new GenerationSlots(limit),
        },
      );
      try {
        for (let round = 1; round <= 2; round++) {
          release = batchDeferred<void>();
          full = batchDeferred<void>();
          const jobs = Array.from({ length: limit }, () => {
            const hold = live.reserve();
            assert.ok(hold);
            return hold.engine.generate({
              prompt: 'Say blue',
              maxTokens: limit <= 16 ? 4 : 128,
              signal: t.signal,
            });
          });
          const completed = Promise.all(jobs);
          try {
            await Promise.race([full.promise, completed]);
            assert.equal(active, limit);
            assert.equal(live.reserve(), undefined);
            assert.equal(calls, round * limit);
          } finally {
            release.resolve();
          }
          const answers = await completed;
          assert.ok(answers.every((answer) => answer.text.length > 0));
          assert.equal(active, 0);
          assert.equal(peak, limit);
        }
        t.diagnostic(
          (limit <= 16 ? 'Native ' : 'Controlled ') +
            (n ?? 'default') +
            ' peak ' +
            peak +
            ' calls ' +
            calls,
        );
      } finally {
        release.resolve();
        await live.stop();
      }
    }
  },
);
