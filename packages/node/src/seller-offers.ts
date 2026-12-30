// Prepares the seller's offers for advertisement: builds each engine through the registry at the offer's
// own URL and runs its private warmup, one offer at a time so warmups never compete for memory. Startup
// needs one ready offer; the others are warmed again in the background until they are ready or the seller
// stops. Starts no process and binds no port; the seller runs its engines.
import { setTimeout as sleep } from 'node:timers/promises';

import { SELLER_READINESS } from '@gyblos/config';
import { GenerationSlots } from '@gyblos/core/generation-slots';
import {
  CONTROL_METERING_MODES,
  ENGINE_ERROR_CODES,
} from '@gyblos/protocol/constants';
import type { EngineDescription } from '@gyblos/protocol/engine';
import {
  assertMemoryHeadroom,
  type MemorySnapshot,
} from '@gyblos/runtime/memory';

import type { CachedInputRecorder } from './cached-input';
import { NODE_ERROR_CODES } from './constants';
import { checkedControlOffer } from './control-offers';
import { observeControlReadiness } from './control-readiness';
import { createDeclaredEstimate } from './declared-estimate';
import type {
  EngineDependencies,
  OfferMetering,
  PreparedEngine,
} from './engine-factory';
import {
  prepareSellerEngine,
  probeSellerEngine,
  type ReadinessRecord,
} from './engine-readiness';
import { createSellerEngine } from './engine-registry';
import { NodeError, startupErrorCode, type StartupErrorCode } from './errors';
import { DECLARED_METER, recountedMeter, type FreeMeter } from './free-meter';
import { minimumOfferPrices } from './offer-cost';
import type { EarningsRecorder } from './offer-earnings';
import { readingSpeedEngine } from './reading-speed';
import type { LiveSellerOffer } from './seller-offer-set';
import type { SellerOfferSettings, SellerSettings } from './seller-settings';
import { upstreamFor } from './upstream-run';

export interface SellerOfferDependencies extends EngineDependencies {
  snapshot: () => Promise<MemorySnapshot>;
  // Each warmup's private outcome, by config.toml [[offers]] index.
  record: (index: number, record: ReadinessRecord) => Promise<void>;
  // The engine registry unless a test supplies its own plugins.
  create?: typeof createSellerEngine;
  capacity?: { perOffer: number; slots?: GenerationSlots };
  now?: () => number;
  cachedInput?: CachedInputRecorder;
  earnings?: EarningsRecorder;
}

export interface PendingSellerOffer {
  settings: SellerOfferSettings;
  prepared: PreparedEngine;
}
export interface WarmedSellerOffer extends PendingSellerOffer {
  model: EngineDescription;
  offerExpiresAt: number;
}

async function warm(
  offer: PendingSellerOffer,
  dependencies: SellerOfferDependencies,
  signal?: AbortSignal,
): Promise<WarmedSellerOffer> {
  const { index } = offer.settings.engine;
  const ready = await prepareSellerEngine(offer.prepared.engine, {
    policy: offer.prepared.readiness,
    snapshot: dependencies.snapshot,
    record: (record) => dependencies.record(index, record),
    ...(dependencies.now ? { now: dependencies.now } : {}),
    ...(signal ? { signal } : {}),
  });
  return { ...offer, ...ready };
}

const MAY_STILL_LOAD: ReadonlySet<StartupErrorCode | undefined> = new Set([
  ENGINE_ERROR_CODES.UNAVAILABLE,
  ENGINE_ERROR_CODES.TIMEOUT,
  ENGINE_ERROR_CODES.INTERRUPTED,
  ENGINE_ERROR_CODES.RATE_LIMITED,
  ENGINE_ERROR_CODES.REJECTED,
  NODE_ERROR_CODES.SELLER_MEMORY_HEADROOM,
]);
const mayStillLoad = (error: unknown) =>
  MAY_STILL_LOAD.has(startupErrorCode(error));

export interface EngineWait {
  waiting?: (code: StartupErrorCode | undefined) => Promise<void>;
  firstRetryMs?: number;
  delay?: (ms: number) => Promise<unknown>;
}

// Throws the first offer's failure when no offer is ready.
export async function prepareSellerOffers(
  settings: Pick<SellerSettings, 'offers'>,
  dependencies: SellerOfferDependencies & EngineWait,
) {
  const create = dependencies.create ?? createSellerEngine;
  const offers = settings.offers.map((offer) => ({
    settings: offer,
    prepared: create(offer.engine, {
      fetch: dependencies.fetch,
      environment: dependencies.environment,
    }),
  }));
  let retryMs = dependencies.firstRetryMs ?? SELLER_READINESS.firstRetryMs;
  for (;;) {
    const ready: WarmedSellerOffer[] = [];
    const pending: PendingSellerOffer[] = [];
    const failures: unknown[] = [];
    for (const offer of offers) {
      try {
        ready.push(await warm(offer, dependencies));
      } catch (error) {
        failures.push(error);
        pending.push(offer);
      }
    }
    if (ready.length) return { ready, pending };
    if (!dependencies.waiting || !failures.some(mayStillLoad))
      throw failures[0];
    const shown = failures.find((error) => !mayStillLoad(error)) ?? failures[0];
    await dependencies.waiting(startupErrorCode(shown));
    await (dependencies.delay ?? sleep)(retryMs);
    retryMs = Math.min(retryMs * 2, SELLER_READINESS.retryMs);
  }
}

export async function assertOffersHeadroom(
  ready: readonly WarmedSellerOffer[],
  snapshot: SellerOfferDependencies['snapshot'],
) {
  const local = ready.flatMap(({ prepared: { readiness } }) =>
    readiness.localResources ? [readiness] : [],
  );
  if (!local.length) return;
  const observed = await snapshot();
  for (const { minimumFreeBytes } of local)
    assertMemoryHeadroom(observed, minimumFreeBytes);
}

function tokenizerUnavailable(cause: unknown): never {
  if (cause instanceof NodeError) throw cause;
  throw new NodeError(NODE_ERROR_CODES.TOKENIZER_UNAVAILABLE, { cause });
}
export async function offerMeter(metering: OfferMetering): Promise<FreeMeter> {
  return metering.mode === CONTROL_METERING_MODES.RECOUNTED
    ? recountedMeter(await metering.tokenizer().catch(tokenizerUnavailable))
    : DECLARED_METER;
}

// The warmed offer as the seller serves it: its readiness renews in the background once started.
export async function liveSellerOffer(
  warmed: WarmedSellerOffer,
  dependencies: Pick<
    SellerOfferDependencies,
    'snapshot' | 'now' | 'capacity' | 'cachedInput' | 'earnings'
  >,
): Promise<LiveSellerOffer> {
  const { prepared, settings } = warmed;
  const perOffer =
    settings.offer.maxConcurrentRequests ??
    dependencies.capacity?.perOffer ??
    1;
  const slots = dependencies.capacity?.slots ?? new GenerationSlots(perOffer);
  // Every generation teaches the offer how fast it reads, so its quotes refuse what it cannot read in time.
  const reading = readingSpeedEngine(prepared.engine, (answer) =>
    dependencies.cachedInput?.record(settings.offer.modelId, answer),
  );
  const observation = observeControlReadiness(
    reading.engine,
    warmed.offerExpiresAt,
    dependencies.now ?? Date.now,
    {
      model: warmed.model,
      check: (signal) =>
        probeSellerEngine(prepared.engine, signal, {
          policy: prepared.readiness,
          snapshot: dependencies.snapshot,
        }),
    },
    { perOffer, slots },
  );
  const meter = await offerMeter(prepared.metering);
  const minimum = minimumOfferPrices(settings.cost);
  const upstream = upstreamFor(settings, dependencies.earnings);
  const live: LiveSellerOffer = {
    ...(upstream && { upstream }),
    ...(minimum && { minimumNetPrices: minimum }),
    index: settings.engine.index,
    selection: prepared.selection,
    offer: settings.offer,
    model: warmed.model,
    capabilities: prepared.engine.capabilities(),
    tools:
      (prepared.engine.supportsTools?.() ?? false) &&
      meter.supportsToolCalls === true,
    meteringMode: prepared.metering.mode,
    readiness: observation.readiness,
    readingTokensPerSecond: reading.tokensPerSecond,
    engine: observation.engine,
    reserve: observation.reserve,
    meter,
    ...(prepared.metering.mode === CONTROL_METERING_MODES.DECLARED
      ? { estimate: createDeclaredEstimate() }
      : {}),
    observation,
  };
  checkedControlOffer(live);
  return live;
}

// Warms the offers that were not ready at startup again, one at a time, every retryMs; each that becomes
// ready is handed to add. stop() aborts a warmup in progress and settles once it has.
export function retrySellerOffers(
  pending: readonly PendingSellerOffer[],
  dependencies: SellerOfferDependencies & {
    add: (offer: LiveSellerOffer) => Promise<void>;
    retryMs?: number;
  },
) {
  const waiting = [...pending];
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = Promise.resolve();
  const attempt = async () => {
    for (const offer of [...waiting]) {
      if (controller.signal.aborted) return;
      const slots = dependencies.capacity?.slots;
      const asked = new AbortController();
      const place = slots?.takeForCheck(
        () => asked.abort(),
        () => !asked.signal.aborted,
      );
      if (slots && !place) return;
      let warmed: WarmedSellerOffer;
      try {
        warmed = await warm(
          offer,
          dependencies,
          AbortSignal.any([controller.signal, asked.signal]),
        );
      } catch {
        // Still pending; its readiness record says why.
        continue;
      } finally {
        place?.free();
      }
      // Warmed once: a failure past this point is not transient, so the offer is not retried.
      waiting.splice(waiting.indexOf(offer), 1);
      try {
        const live = await liveSellerOffer(warmed, dependencies);
        if (controller.signal.aborted) return;
        await dependencies.add(live);
      } catch {
        // Not served; startup would have refused the same offer.
      }
    }
  };
  const schedule = () => {
    if (controller.signal.aborted || !waiting.length) return;
    timer = setTimeout(() => {
      running = attempt().finally(schedule);
    }, dependencies.retryMs ?? SELLER_READINESS.retryMs);
  };
  schedule();
  return {
    pending: () => waiting.map((offer) => offer.settings.engine.index),
    async stop() {
      controller.abort();
      clearTimeout(timer);
      await running;
    },
  };
}
