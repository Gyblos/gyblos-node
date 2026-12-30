// Owns cached seller readiness, actual inference activity and bounded background renewal.
import { addAbortListener } from 'node:events';

import { SELLER_READINESS } from '@gyblos/config';
import type { QuoteReadiness } from '@gyblos/core/control-quotes';
import {
  GenerationSlots,
  type CheckPlace,
} from '@gyblos/core/generation-slots';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import { controlInteger } from '@gyblos/protocol/control-validation';
import {
  engineAnswered,
  EngineError,
  type Engine,
  type EngineDescription,
  type EngineInput,
} from '@gyblos/protocol/engine';

import {
  EngineEvidence,
  engineTraits,
  isDeadline,
  isTransportReset,
  sameModel,
  unlessAborted,
  type SellerReadinessRenewal,
} from './engine-evidence';

export interface GenerationHold {
  engine: Engine;
  readiness: () => QuoteReadiness;
  release(): void;
}
export interface GenerationCapacity {
  perOffer: number;
  slots: GenerationSlots;
}
class SellerReadiness {
  readonly engine: Engine;
  private reserved = 0;
  private active = 0;
  private draining = 0;
  private generation = 1;
  private observedAt: number;
  private validUntil: number;
  private suspected = false;
  private confirming = false;
  private checkedAt = Number.NEGATIVE_INFINITY;
  private failed = false;
  private stopped = false;
  private running = false;
  private missed = false;
  private checking: AbortController | undefined;
  private place: CheckPlace | undefined;
  private readonly evidence: EngineEvidence;
  private loop: ReturnType<typeof setTimeout> | undefined;
  private wake: (() => void) | undefined;
  private available: (() => Promise<void>) | undefined;
  constructor(
    private readonly source: Engine,
    validUntil: number,
    private readonly now: () => number,
    private readonly renewal?: SellerReadinessRenewal,
    private readonly capacity: GenerationCapacity = {
      perOffer: 1,
      slots: new GenerationSlots(1),
    },
  ) {
    controlInteger(capacity.perOffer, 1);
    if (renewal) {
      for (const milliseconds of [
        renewal.tickMs,
        renewal.renewBeforeMs,
        renewal.timeoutMs,
      ])
        if (milliseconds !== undefined) controlInteger(milliseconds, 1);
    }
    this.evidence = new EngineEvidence(source, now);
    this.observedAt = now();
    this.validUntil = validUntil;
    this.engine = this.observed(async (input) => {
      try {
        return await this.generate(input);
      } finally {
        this.settled();
      }
    });
  }
  private get parallel() {
    return this.capacity.perOffer > 1;
  }
  private get occupied() {
    return this.reserved + this.active + (this.heldCheck ? 1 : 0);
  }
  private get heldCheck() {
    return this.place?.replaced ? undefined : this.checking;
  }
  private get stuck() {
    return this.draining + (this.heldCheck?.signal.aborted ? 1 : 0);
  }
  private get hung() {
    const kept = this.place?.replaced && this.current();
    return this.checking?.signal.aborted === true && !kept;
  }
  private get withheld() {
    return this.stuck >= this.capacity.perOffer && this.active <= this.draining;
  }
  private get yielding() {
    return (
      this.heldCheck?.signal.aborted === false &&
      !this.confirming &&
      this.current()
    );
  }
  private get taken() {
    return this.occupied - (this.yielding ? 1 : 0);
  }
  private current(now = this.now()) {
    return this.observedAt <= now && this.validUntil > now;
  }
  private invalidate() {
    this.validUntil = 0;
    this.generation++;
  }
  private fail() {
    this.failed = true;
    this.invalidate();
  }
  private observed(generate: Engine['generate']): Engine {
    const { source } = this;
    return {
      ...engineTraits(source),
      generate,
    };
  }
  private changed() {
    if (!this.parallel) this.generation++;
  }
  private doubt(answered = false) {
    this.evidence.forget();
    if (this.parallel || answered) this.suspected = true;
    else this.validUntil = 0;
  }
  private ending(now: number) {
    return (
      this.validUntil - now <=
      (this.renewal?.renewBeforeMs ?? SELLER_READINESS.renewBeforeMs)
    );
  }
  private due(now: number) {
    return this.suspected || now < this.observedAt || this.ending(now);
  }
  private readonly retry = () => {
    if (this.loop && !this.checking) this.wake?.();
    else this.missed = true;
  };
  private settled() {
    const now = this.now();
    const idle = this.reserved + this.active === 0;
    const tickMs = this.renewal?.tickMs ?? SELLER_READINESS.tickMs;
    const lapsed = !this.parallel && idle && this.validUntil <= now;
    const doubted = (this.parallel || this.suspected) && this.due(now);
    if (lapsed || (doubted && now - this.checkedAt >= tickMs)) this.retry();
    else if (idle) void this.available?.();
  }
  private async generate(input: EngineInput) {
    const { signal } = input;
    signal?.throwIfAborted();
    if (this.failed || this.stuck >= this.capacity.perOffer)
      throw new EngineError(ENGINE_ERROR_CODES.UNAVAILABLE);
    this.active++;
    this.changed();
    const abort = () => {
      this.draining++;
      if (isDeadline(signal?.reason)) this.doubt();
      this.changed();
    };
    const listener = signal && addAbortListener(signal, abort);
    try {
      if (this.occupied > this.capacity.perOffer) this.checking?.abort();
      signal?.throwIfAborted();
      const result = await this.source.generate(this.evidence.watched(input));
      signal?.throwIfAborted();
      if (result.text || result.toolCalls?.length || result.reasoning)
        this.evidence.worked();
      return result;
    } catch (error) {
      if (!signal?.aborted && !isTransportReset(error))
        this.doubt(engineAnswered(error));
      throw error;
    } finally {
      listener?.[Symbol.dispose]();
      if (signal?.aborted) this.draining--;
      this.active--;
      this.changed();
    }
  }
  readonly reserve = (): GenerationHold | undefined => {
    if (this.stopped || this.taken >= this.capacity.perOffer) return undefined;
    const required =
      this.reserved + this.active + 1 === this.capacity.perOffer
        ? this.place
        : undefined;
    const place = this.capacity.slots.take(required);
    if (!place) return undefined;
    this.reserved++;
    let waiting = true;
    const leave = () => {
      if (!waiting) return false;
      waiting = false;
      return true;
    };
    return {
      engine: this.observed(async (input) => {
        if (!leave()) throw new EngineError(ENGINE_ERROR_CODES.UNAVAILABLE);
        try {
          try {
            if (place.ready) await unlessAborted(place.ready, input.signal);
          } finally {
            this.reserved--;
          }
          return await this.generate(input);
        } finally {
          place.free();
          this.settled();
        }
      }),
      readiness: () => ({ ...this.readiness(), busy: false }),
      release: () => {
        if (!leave()) return;
        this.reserved--;
        place.free();
        this.settled();
      },
    };
  };
  readonly readiness = (): QuoteReadiness => {
    const { perOffer, slots } = this.capacity;
    return {
      generation: this.generation,
      busy:
        (slots.full && !this.hung) ||
        (this.taken > this.stuck && this.taken >= perOffer),
      observedAt: this.observedAt,
      validUntil:
        this.stopped || this.draining >= perOffer || this.withheld
          ? 0
          : this.validUntil,
    };
  };
  async tick(): Promise<boolean> {
    const renewal = this.renewal;
    const now = this.now();
    if (!renewal || this.stopped || this.checking || !this.due(now))
      return false;
    if (this.occupied >= this.capacity.perOffer) return this.proven(renewal);
    const controller = new AbortController();
    const { slots } = this.capacity;
    const place = slots.takeForCheck(
      () => controller.abort(),
      () => this.yielding,
    );
    if (!place) {
      slots.wait(this.retry);
      return this.proven(renewal);
    }
    if (!this.current(now)) this.invalidate();
    this.confirming = this.suspected;
    this.suspected = false;
    this.checkedAt = now;
    const { generation } = this;
    this.checking = controller;
    this.place = place;
    const timer = setTimeout(() => {
      this.fail();
      controller.abort();
    }, renewal.timeoutMs ?? SELLER_READINESS.timeoutMs);
    const cancelled = new Promise<false>((resolve) => {
      const cancel = () => {
        clearTimeout(timer);
        resolve(false);
      };
      controller.signal.addEventListener('abort', cancel, { once: true });
    });
    const operation = Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        return renewal.check(controller.signal);
      })
      .then(
        (result) => this.accept(result, generation, now, controller),
        () => false,
      )
      .then((passed) => {
        if (!passed && !controller.signal.aborted) this.fail();
        return passed;
      })
      .finally(() => {
        clearTimeout(timer);
        const { withheld } = this;
        this.checking = undefined;
        this.confirming = false;
        this.place = undefined;
        place.free();
        if (withheld) void this.available?.();
      });
    // Keep checking occupied until actual settlement; an ignored abort cannot spawn another check.
    return Promise.race([operation, cancelled]);
  }
  private accept(
    result: { model: EngineDescription; offerExpiresAt: number },
    generation: number,
    startedAt: number,
    controller: AbortController,
  ) {
    const now = this.now();
    const expected = this.renewal!.model;
    if (
      this.stopped ||
      controller.signal.aborted ||
      (!this.parallel && this.generation !== generation) ||
      now < startedAt ||
      !Number.isSafeInteger(result.offerExpiresAt) ||
      result.offerExpiresAt <= now ||
      !sameModel(result.model, expected)
    )
      return false;
    this.renew(now, result.offerExpiresAt);
    return true;
  }
  private renew(now: number, validUntil: number) {
    this.failed = false;
    this.observedAt = now;
    this.validUntil = validUntil;
    this.generation++;
  }
  private async proven({ model }: SellerReadinessRenewal) {
    if (this.failed || !this.ending(this.now())) return false;
    const same = await this.evidence.confirms(model);
    if (this.stopped || this.failed || same === undefined) return false;
    if (!same) this.fail();
    const { validUntil } = this.evidence;
    if (!same || validUntil <= this.validUntil) return false;
    this.renew(this.now(), validUntil);
    return true;
  }
  start(onAvailable?: () => Promise<unknown>) {
    if (!this.renewal || this.stopped || this.running) return;
    this.running = true;
    const available = async () => {
      const state = this.readiness();
      const now = this.now();
      if (!this.stopped && state.observedAt <= now && state.validUntil > now)
        await onAvailable?.();
    };
    const invalidate = () => this.invalidate();
    this.available = () => available().catch(invalidate);
    const run = () => {
      clearTimeout(this.loop);
      this.loop = undefined;
      if (!this.checking) this.missed = false;
      void this.tick().then(available).catch(invalidate).finally(next);
      if (this.checking) schedule();
    };
    const next = () => {
      if (!this.stopped && this.missed && !this.checking) run();
      else schedule();
    };
    const schedule = () => {
      if (this.stopped || this.loop) return;
      const tickMs = this.renewal!.tickMs ?? SELLER_READINESS.tickMs;
      const left = this.validUntil - this.now();
      this.loop = setTimeout(run, left > 0 ? Math.min(left, tickMs) : tickMs);
    };
    this.wake = () => {
      if (!this.stopped && this.loop) run();
    };
    schedule();
  }
  async stop() {
    this.stopped = true;
    this.validUntil = 0;
    this.generation++;
    clearTimeout(this.loop);
    this.loop = undefined;
    this.checking?.abort();
  }
}
export function observeControlReadiness(
  engine: Engine,
  validUntil: number,
  now: () => number = Date.now,
  renewal?: SellerReadinessRenewal,
  capacity?: GenerationCapacity,
) {
  return new SellerReadiness(engine, validUntil, now, renewal, capacity);
}
