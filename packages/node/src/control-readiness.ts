// Owns cached seller readiness, actual inference activity and bounded background renewal.
import { addAbortListener } from 'node:events';

import { SELLER_READINESS } from '@gyblos/config';
import type { QuoteReadiness } from '@gyblos/core/control-quotes';
import type { GenerationSlots } from '@gyblos/core/generation-slots';
import {
  ENGINE_ERROR_CODES,
  FREE_EXECUTION_CODES,
} from '@gyblos/protocol/constants';
import { controlInteger } from '@gyblos/protocol/control-validation';
import {
  EngineError,
  type Engine,
  type EngineDescription,
  type EngineInput,
} from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  BatchReadResetError,
  BatchWriteResetError,
} from '@gyblos/transport-iroh/batch-server';
import { ResponseWriteError } from '@gyblos/transport-iroh/control-io';

const DEADLINES: ReadonlySet<unknown> = new Set([
  PAID_EXECUTION_CODES.TIMEOUT,
  FREE_EXECUTION_CODES.TIMEOUT,
]);
function isDeadline(reason: unknown) {
  return (
    reason instanceof Error && 'code' in reason && DEADLINES.has(reason.code)
  );
}
function isTransportReset(error: unknown) {
  return (
    error instanceof ResponseWriteError ||
    error instanceof BatchWriteResetError ||
    error instanceof BatchReadResetError
  );
}

export interface SellerReadinessRenewal {
  model: EngineDescription;
  // Must settle only when its underlying work settles, even after cancellation.
  check: (
    signal: AbortSignal,
  ) => Promise<{ model: EngineDescription; offerExpiresAt: number }>;
  tickMs?: number;
  renewBeforeMs?: number;
  timeoutMs?: number;
}
export interface GenerationHold {
  engine: Engine;
  readiness: () => QuoteReadiness;
  release(): void;
}
export interface GenerationCapacity {
  perOffer: number;
  slots?: GenerationSlots;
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
  private checkedAt = Number.NEGATIVE_INFINITY;
  private failed = false;
  private stopped = false;
  private running = false;
  private missed = false;
  private checking: AbortController | undefined;
  private loop: ReturnType<typeof setTimeout> | undefined;
  private wake: (() => void) | undefined;
  private available: (() => Promise<void>) | undefined;
  constructor(
    private readonly source: Engine,
    validUntil: number,
    private readonly now: () => number,
    private readonly renewal?: SellerReadinessRenewal,
    private readonly capacity: GenerationCapacity = { perOffer: 1 },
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
    return this.reserved + this.active + (this.checking ? 1 : 0);
  }
  private get stuck() {
    return this.draining + (this.checking?.signal.aborted ? 1 : 0);
  }
  private get withheld() {
    return this.stuck >= this.capacity.perOffer && this.active <= this.draining;
  }
  private get yielding() {
    return (
      !this.capacity.slots &&
      this.checking?.signal.aborted === false &&
      this.current()
    );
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
      describe: () => source.describe(),
      capabilities: () => source.capabilities(),
      ...(source.supportsTools
        ? { supportsTools: () => source.supportsTools!() }
        : {}),
      generate,
    };
  }
  private changed() {
    if (!this.parallel) this.generation++;
  }
  private doubt() {
    if (this.parallel) this.suspected = true;
    else this.validUntil = 0;
  }
  private due(now: number) {
    return (
      this.suspected ||
      now < this.observedAt ||
      this.validUntil - now <=
        (this.renewal?.renewBeforeMs ?? SELLER_READINESS.renewBeforeMs)
    );
  }
  private readonly retry = () => {
    if (this.loop && !this.checking) this.wake?.();
    else this.missed = true;
  };
  private settled() {
    const now = this.now();
    const idle = this.reserved + this.active === 0;
    const tickMs = this.renewal?.tickMs ?? SELLER_READINESS.tickMs;
    if (
      this.parallel
        ? this.due(now) && now - this.checkedAt >= tickMs
        : idle && this.validUntil <= now
    )
      if (this.capacity.slots) this.retry();
      else this.wake?.();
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
      const result = await this.source.generate(input);
      signal?.throwIfAborted();
      return result;
    } catch (error) {
      if (!signal?.aborted && !isTransportReset(error)) this.doubt();
      throw error;
    } finally {
      listener?.[Symbol.dispose]();
      if (signal?.aborted) this.draining--;
      this.active--;
      this.changed();
    }
  }
  readonly reserve = (): GenerationHold | undefined => {
    const { slots } = this.capacity;
    if (!slots)
      return {
        engine: this.engine,
        readiness: this.readiness,
        release: () => {},
      };
    if (this.stopped || this.occupied >= this.capacity.perOffer)
      return undefined;
    const free = slots.take();
    if (!free) return undefined;
    this.reserved++;
    let waiting = true;
    const leave = () => {
      if (!waiting) return false;
      waiting = false;
      this.reserved--;
      return true;
    };
    return {
      engine: this.observed(async (input) => {
        if (!leave()) throw new EngineError(ENGINE_ERROR_CODES.UNAVAILABLE);
        try {
          return await this.generate(input);
        } finally {
          free();
          this.settled();
        }
      }),
      readiness: () => ({ ...this.readiness(), busy: false }),
      release: () => {
        if (!leave()) return;
        free();
        this.settled();
      },
    };
  };
  readonly readiness = (): QuoteReadiness => {
    const { perOffer, slots } = this.capacity;
    const taken = this.occupied - (this.yielding ? 1 : 0);
    return {
      generation: this.generation,
      busy: slots?.full || (taken > this.stuck && taken >= perOffer),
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
    if (
      !renewal ||
      this.stopped ||
      this.checking ||
      this.occupied >= this.capacity.perOffer ||
      !this.due(now)
    )
      return false;
    const { slots } = this.capacity;
    const free = slots ? slots.take() : () => {};
    if (!free) {
      slots?.wait(this.retry);
      return false;
    }
    if (!this.current(now)) this.invalidate();
    this.suspected = false;
    this.checkedAt = now;
    const { generation } = this;
    const controller = new AbortController();
    this.checking = controller;
    const cancelled = new Promise<false>((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(false), {
        once: true,
      });
    });
    const timer = setTimeout(() => {
      this.fail();
      controller.abort();
    }, renewal.timeoutMs ?? SELLER_READINESS.timeoutMs);
    const clearDeadline = () => clearTimeout(timer);
    controller.signal.addEventListener('abort', clearDeadline, { once: true });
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
        controller.signal.removeEventListener('abort', clearDeadline);
        const { withheld } = this;
        this.checking = undefined;
        free();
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
      result.model.name !== expected.name ||
      result.model.digest !== expected.digest ||
      result.model.contextTokens !== expected.contextTokens
    )
      return false;
    this.failed = false;
    this.observedAt = now;
    this.validUntil = result.offerExpiresAt;
    this.generation++;
    return true;
  }
  start(onAvailable?: () => Promise<unknown>) {
    if (!this.renewal || this.stopped || this.running) return;
    this.running = true;
    const available = async () => {
      const state = this.readiness();
      const now = this.now();
      if (
        !this.stopped &&
        (this.capacity.slots || !state.busy) &&
        state.observedAt <= now &&
        state.validUntil > now
      )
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
