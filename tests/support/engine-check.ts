import { OFFER_LIFETIME_MS } from '@gyblos/core/constants';
import { observeControlReadiness } from '@gyblos/node/control-readiness';
import type { LiveSellerOffer } from '@gyblos/node/seller-offer-set';
import type { EngineDescription } from '@gyblos/protocol/engine';

import { batchDeferred } from './batch-deferred';

export const CHECK_LEFT_MS = 100_000;

export function heldEngineCheck(
  live: LiveSellerOffer,
  now: () => number,
  timing: { tickMs?: number; timeoutMs?: number } = {},
) {
  const { engine } = live;
  let running = 0;
  let most = 0;
  let started = 0;
  let begun = batchDeferred<AbortSignal>();
  let outcome = batchDeferred<Partial<EngineDescription> | Error>();
  const observation = observeControlReadiness(
    engine,
    now() + CHECK_LEFT_MS,
    now,
    {
      model: live.model,
      ...timing,
      check: async (signal) => {
        started++;
        running++;
        most = Math.max(most, running);
        begun.resolve(signal);
        const result = await outcome.promise.finally(() => {
          running--;
        });
        if (result instanceof Error) throw result;
        return {
          model: { ...live.model, ...result },
          offerExpiresAt: now() + OFFER_LIFETIME_MS,
        };
      },
    },
  );
  live.readiness = observation.readiness;
  live.engine = observation.engine;
  live.reserve = observation.reserve;
  live.observation = observation;
  return {
    observation,
    started: () => started,
    most: () => most,
    async begin() {
      const done = observation.tick();
      return { done, signal: await begun.promise };
    },
    signal: () => begun.promise,
    answering(end: Promise<void>) {
      const { generate } = engine;
      engine.generate = async (input) => {
        await end;
        engine.generate = generate;
        return generate(input);
      };
      return observation.engine.generate({ prompt: 'synthetic', maxTokens: 1 });
    },
    finish(result: Partial<EngineDescription> | Error = {}) {
      const { resolve } = outcome;
      begun = batchDeferred<AbortSignal>();
      outcome = batchDeferred<Partial<EngineDescription> | Error>();
      resolve(result);
    },
  };
}
