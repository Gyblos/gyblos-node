import { addAbortListener } from 'node:events';

import { OFFER_LIFETIME_MS } from '@gyblos/core/constants';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import type {
  Engine,
  EngineDescription,
  EngineInput,
} from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  BatchReadResetError,
  BatchWriteResetError,
} from '@gyblos/transport-iroh/batch-server';
import { ResponseWriteError } from '@gyblos/transport-iroh/control-io';

export interface SellerReadinessRenewal {
  model: EngineDescription;
  check: (
    signal: AbortSignal,
  ) => Promise<{ model: EngineDescription; offerExpiresAt: number }>;
  tickMs?: number;
  renewBeforeMs?: number;
  timeoutMs?: number;
}
const DEADLINES: ReadonlySet<unknown> = new Set([
  PAID_EXECUTION_CODES.TIMEOUT,
  FREE_EXECUTION_CODES.TIMEOUT,
]);
export function isDeadline(reason: unknown) {
  return (
    reason instanceof Error && 'code' in reason && DEADLINES.has(reason.code)
  );
}
export function isTransportReset(error: unknown) {
  return (
    error instanceof ResponseWriteError ||
    error instanceof BatchWriteResetError ||
    error instanceof BatchReadResetError
  );
}
export function sameModel(left: EngineDescription, right: EngineDescription) {
  return (
    left.name === right.name &&
    left.digest === right.digest &&
    left.contextTokens === right.contextTokens
  );
}

export const engineTraits = (source: Engine): Omit<Engine, 'generate'> => ({
  describe: () => source.describe(),
  capabilities: () => source.capabilities(),
  ...(source.supportsTools
    ? { supportsTools: () => source.supportsTools!() }
    : {}),
  sendsOneToolCall: () => source.sendsOneToolCall?.() === true,
});

export async function unlessAborted(
  work: Promise<void>,
  signal: AbortSignal | undefined,
) {
  signal?.throwIfAborted();
  if (!signal) return work;
  let listener: Disposable | undefined;
  const cut = new Promise<never>((_resolve, reject) => {
    listener = addAbortListener(signal, () => reject(signal.reason));
  });
  try {
    await Promise.race([work, cut]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

export class EngineEvidence {
  private workedAt = Number.NEGATIVE_INFINITY;
  private asking = false;
  constructor(
    private readonly engine: Engine,
    private readonly now: () => number,
  ) {}
  get validUntil() {
    return this.workedAt + OFFER_LIFETIME_MS;
  }
  worked() {
    this.workedAt = this.now();
  }
  forget() {
    this.workedAt = Number.NEGATIVE_INFINITY;
  }
  watched(input: EngineInput): EngineInput {
    return {
      ...input,
      onFragment: async () => {
        if (!input.signal?.aborted) this.worked();
        await input.onFragment?.();
      },
    };
  }
  async confirms(model: EngineDescription): Promise<boolean | undefined> {
    if (this.asking || !(this.validUntil > this.now())) return undefined;
    this.asking = true;
    try {
      return sameModel(await this.engine.describe(), model);
    } catch {
      return undefined;
    } finally {
      this.asking = false;
    }
  }
}
