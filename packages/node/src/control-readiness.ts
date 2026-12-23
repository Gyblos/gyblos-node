// Owns cached seller readiness, actual inference activity and bounded background renewal.
import { addAbortListener } from 'node:events';

import { SELLER_READINESS } from '@gyblos/config';
import type { QuoteReadiness } from '@gyblos/core/control-quotes';
import {
  ENGINE_ERROR_CODES,
  FREE_EXECUTION_CODES,
} from '@gyblos/protocol/constants';
import { controlInteger } from '@gyblos/protocol/control-validation';
import {
  EngineError,
  type Engine,
  type EngineDescription,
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
class SellerReadiness {
  readonly engine: Engine;
  private active = 0;
  private draining = 0;
  private generation = 1;
  private observedAt: number;
  private validUntil: number;
  private failed = false;
  private stopped = false;
  private running = false;
  private checking: AbortController | undefined;
  private loop: ReturnType<typeof setTimeout> | undefined;
  private wake: (() => void) | undefined;
  private available: (() => Promise<void>) | undefined;
  constructor(
    engine: Engine,
    validUntil: number,
    private readonly now: () => number,
    private readonly renewal?: SellerReadinessRenewal,
  ) {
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
    this.engine = {
      describe: () => engine.describe(),
      capabilities: () => engine.capabilities(),
      ...(engine.supportsTools
        ? { supportsTools: () => engine.supportsTools!() }
        : {}),
      generate: async (input) => {
        const { signal } = input;
        signal?.throwIfAborted();
        if (this.draining || this.failed || this.checking?.signal.aborted)
          throw new EngineError(ENGINE_ERROR_CODES.UNAVAILABLE);
        this.active++;
        this.generation++;
        const abort = () => {
          this.draining++;
          if (isDeadline(signal?.reason)) this.validUntil = 0;
          this.generation++;
        };
        const listener = signal && addAbortListener(signal, abort);
        try {
          this.checking?.abort();
          signal?.throwIfAborted();
          const result = await engine.generate(input);
          signal?.throwIfAborted();
          return result;
        } catch (error) {
          if (!signal?.aborted && !isTransportReset(error)) this.validUntil = 0;
          throw error;
        } finally {
          listener?.[Symbol.dispose]();
          if (signal?.aborted) this.draining--;
          this.active--;
          this.generation++;
          if (this.active === 0) this.ended();
        }
      },
    };
  }
  readonly readiness = (): QuoteReadiness => ({
    generation: this.generation,
    busy:
      this.active > this.draining ||
      (this.checking?.signal.aborted === false && !this.current()),
    observedAt: this.observedAt,
    validUntil:
      this.stopped || this.draining || this.held() ? 0 : this.validUntil,
  });
  private current(now = this.now()) {
    return this.observedAt <= now && this.validUntil > now;
  }
  private held() {
    return this.active === 0 && this.checking?.signal.aborted === true;
  }
  private invalidate() {
    this.validUntil = 0;
    this.generation++;
  }
  private fail() {
    this.failed = true;
    this.invalidate();
  }
  async tick(): Promise<boolean> {
    const renewal = this.renewal;
    const now = this.now();
    if (
      !renewal ||
      this.stopped ||
      this.checking ||
      this.active > 0 ||
      (now >= this.observedAt &&
        this.validUntil - now >
          (renewal.renewBeforeMs ?? SELLER_READINESS.renewBeforeMs))
    )
      return false;
    if (!this.current(now)) this.invalidate();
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
        const held = this.held();
        this.checking = undefined;
        if (held) void this.available?.();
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
      this.generation !== generation ||
      now < startedAt ||
      this.active > 0 ||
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
        !state.busy &&
        state.observedAt <= now &&
        state.validUntil > now
      )
        await onAvailable?.();
    };
    const invalidate = () => this.invalidate();
    this.available = () => available().catch(invalidate);
    const run = () => {
      this.loop = undefined;
      void this.tick().then(available).catch(invalidate).finally(schedule);
      if (this.checking) schedule();
    };
    const schedule = () => {
      if (this.stopped || this.loop) return;
      const tickMs = this.renewal!.tickMs ?? SELLER_READINESS.tickMs;
      const left = this.validUntil - this.now();
      this.loop = setTimeout(run, left > 0 ? Math.min(left, tickMs) : tickMs);
    };
    this.wake = () => {
      if (this.stopped || !this.loop) return;
      clearTimeout(this.loop);
      run();
    };
    schedule();
  }
  private ended() {
    if (this.validUntil <= this.now()) this.wake?.();
    else void this.available?.();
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
) {
  return new SellerReadiness(engine, validUntil, now, renewal);
}
