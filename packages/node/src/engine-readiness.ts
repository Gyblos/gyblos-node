// Holds the seller until the engine is ready: describes the model, and for an engine on this machine checks
// memory headroom and runs one bounded private warmup; records the outcome and anchors offer expiry within
// the warmed model's residency. An engine paid per call is never asked to generate here.
import { DIAGNOSTICS } from '@gyblos/config';
import { OFFER_LIFETIME_MS } from '@gyblos/core/constants';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import {
  EngineError,
  type Engine,
  type EngineDescription,
} from '@gyblos/protocol/engine';
import {
  assertMemoryHeadroom,
  type MemorySnapshot,
} from '@gyblos/runtime/memory';

import {
  NODE_ERROR_CODES,
  READINESS_REASONS,
  READINESS_STATUSES,
} from './constants';
import type { EngineReadinessPolicy } from './engine-factory';
import { NodeError } from './errors';

export interface ReadinessRecord {
  status: (typeof READINESS_STATUSES)[keyof typeof READINESS_STATUSES];
  reason: (typeof READINESS_REASONS)[keyof typeof READINESS_REASONS];
  before: MemorySnapshot | null;
  after: MemorySnapshot | null;
  warmupMs: number;
}

export function assertReadinessCurrent(
  offerExpiresAt: number,
  now = Date.now(),
) {
  if (!Number.isSafeInteger(offerExpiresAt) || now >= offerExpiresAt)
    throw new Error(
      'Private engine readiness expired before offer publication.',
    );
}

interface ProbeDependencies {
  // From the engine plugin: the warmup to run, if any, and how long the warmed model stays resident.
  policy: EngineReadinessPolicy;
  snapshot: () => Promise<MemorySnapshot>;
  now?: () => number;
}

// Caller owns the deadline. This promise retains the actual engine-work slot after an abort.
export async function probeSellerEngine(
  engine: Engine,
  signal: AbortSignal,
  dependencies: ProbeDependencies,
) {
  const check = new EngineReadinessCheck(engine, signal, dependencies);
  return check.run();
}

class EngineReadinessCheck {
  before: MemorySnapshot | null = null;
  after: MemorySnapshot | null = null;
  reason: ReadinessRecord['reason'] =
    READINESS_REASONS.MEMORY_OBSERVATION_FAILED;
  private readonly start = performance.now();
  constructor(
    private readonly engine: Engine,
    private readonly signal: AbortSignal,
    private readonly dependencies: ProbeDependencies,
  ) {}
  async run() {
    const { policy } = this.dependencies;
    if (!policy.warmup) return this.describeOnly();
    this.signal.throwIfAborted();
    this.before = await this.dependencies.snapshot();
    this.signal.throwIfAborted();
    this.reason = READINESS_REASONS.INSUFFICIENT_HEADROOM;
    this.assertHeadroom(this.before);
    this.reason = READINESS_REASONS.WARMUP_FAILED;
    if (!(policy.residencyMs > OFFER_LIFETIME_MS))
      throw new Error('Offer lifetime exceeds warmed model residency.');
    const model = await this.engine.describe();
    this.signal.throwIfAborted();
    await this.engine.generate({
      prompt: policy.warmup.prompt,
      maxTokens: policy.warmup.maxTokens,
      signal: this.signal,
    });
    this.signal.throwIfAborted();
    const now = this.dependencies.now ?? Date.now;
    const offerExpiresAt = now() + OFFER_LIFETIME_MS;
    this.reason = READINESS_REASONS.MEMORY_OBSERVATION_FAILED;
    this.after = await this.dependencies.snapshot();
    this.signal.throwIfAborted();
    this.reason = READINESS_REASONS.WARMUP_FAILED;
    if (
      this.before.cgroup &&
      this.after.cgroup &&
      this.after.cgroup.events.oomKill > this.before.cgroup.events.oomKill
    )
      throw new Error('OOM observed during private warmup.');
    this.reason = READINESS_REASONS.INSUFFICIENT_HEADROOM;
    this.assertHeadroom(this.after);
    this.reason = READINESS_REASONS.WARMUP_FAILED;
    assertReadinessCurrent(offerExpiresAt, now());
    return { model, offerExpiresAt };
  }
  // An engine paid per call: its model list is the whole check, and this machine's memory is not its own,
  // so no snapshot is taken or recorded.
  private async describeOnly() {
    this.reason = READINESS_REASONS.WARMUP_FAILED;
    this.signal.throwIfAborted();
    const model = await this.engine.describe();
    this.signal.throwIfAborted();
    const now = this.dependencies.now ?? Date.now;
    const offerExpiresAt = now() + OFFER_LIFETIME_MS;
    assertReadinessCurrent(offerExpiresAt, now());
    return { model, offerExpiresAt };
  }
  // Only an engine on this machine gates on this machine's memory headroom.
  private assertHeadroom(snapshot: MemorySnapshot) {
    const { policy } = this.dependencies;
    if (policy.localResources)
      assertMemoryHeadroom(snapshot, policy.minimumFreeBytes);
  }
  record(passed: boolean): ReadinessRecord {
    return {
      status: passed ? READINESS_STATUSES.PASSED : READINESS_STATUSES.FAILED,
      reason: passed ? READINESS_REASONS.READY : this.reason,
      before: this.before,
      after: this.after,
      warmupMs: performance.now() - this.start,
    };
  }
}

function readinessFailure(reason: ReadinessRecord['reason'], error: unknown) {
  if (reason === READINESS_REASONS.INSUFFICIENT_HEADROOM)
    return new NodeError(NODE_ERROR_CODES.SELLER_MEMORY_HEADROOM);
  if (reason === READINESS_REASONS.WARMUP_TIMEOUT)
    return new EngineError(ENGINE_ERROR_CODES.TIMEOUT);
  return error instanceof EngineError
    ? new EngineError(error.code)
    : new NodeError(NODE_ERROR_CODES.SELLER_ENGINE_WARMUP_FAILED);
}

export async function prepareSellerEngine(
  engine: Engine,
  dependencies: ProbeDependencies & {
    record: (record: ReadinessRecord) => Promise<void>;
    timeoutMs?: number;
    // Stops a background warmup when the seller stops.
    signal?: AbortSignal;
  },
): Promise<{ model: EngineDescription; offerExpiresAt: number }> {
  const controller = new AbortController();
  const check = new EngineReadinessCheck(
    engine,
    controller.signal,
    dependencies,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopped = dependencies.signal;
  let stop = () => {};
  try {
    const result = await Promise.race([
      check.run(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          check.reason = READINESS_REASONS.WARMUP_TIMEOUT;
          controller.abort();
          reject(new Error('Private warmup timed out.'));
        }, dependencies.timeoutMs ?? DIAGNOSTICS.warmupMs);
        stop = () => reject(new Error('Private warmup stopped.'));
        if (stopped?.aborted) stop();
        stopped?.addEventListener('abort', stop, { once: true });
      }),
    ]);
    clearTimeout(timer);
    await dependencies.record(check.record(true));
    return result;
  } catch (error) {
    controller.abort();
    // A stopped seller records nothing more.
    if (!stopped?.aborted) await dependencies.record(check.record(false));
    throw readinessFailure(check.reason, error);
  } finally {
    clearTimeout(timer);
    stopped?.removeEventListener('abort', stop);
  }
}
