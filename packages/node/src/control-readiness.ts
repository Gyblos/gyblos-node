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
        if (this.draining || this.checking?.signal.aborted)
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
      this.active > this.draining || this.checking?.signal.aborted === false,
    observedAt: this.observedAt,
    validUntil: this.stopped || this.draining ? 0 : this.validUntil,
  });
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
    this.validUntil = 0;
    const generation = ++this.generation;
    const controller = new AbortController();
    this.checking = controller;
    const cancelled = new Promise<false>((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(false), {
        once: true,
      });
    });
    const timer = setTimeout(
      () => controller.abort(),
      renewal.timeoutMs ?? SELLER_READINESS.timeoutMs,
    );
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
      .finally(() => {
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', clearDeadline);
        if (this.checking === controller) this.checking = undefined;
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
    const invalidate = () => {
      this.validUntil = 0;
      this.generation++;
    };
    this.available = () => available().catch(invalidate);
    const run = () => {
      this.loop = undefined;
      void this.tick()
        .then(available)
        .catch(invalidate)
        .finally(() => {
          if (!this.stopped) schedule();
        });
    };
    const schedule = () => {
      this.loop = setTimeout(
        run,
        this.renewal!.tickMs ?? SELLER_READINESS.tickMs,
      );
    };
    this.wake = () => {
      if (this.stopped || !this.loop) return;
      clearTimeout(this.loop);
      run();
    };
    schedule();
  }
  private ended() {
    if (this.validUntil === 0) this.wake?.();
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
