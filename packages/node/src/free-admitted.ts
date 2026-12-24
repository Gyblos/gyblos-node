// Runs one verified, metered free request through the free policy and the common execution lifecycle:
// admission with every cap, generation, then finish (refunding a completed recounted sale) and release.
// Free generation has no deadline; the window only observes the request's cancellation.
import { runAdmittedExecution } from '@gyblos/inference';
import {
  ENGINE_DONE_REASONS,
  FREE_EXECUTION_CODES,
} from '@gyblos/protocol/constants';
import {
  FreeExecutionError,
  type FreeExecutionRequest,
  type FreeExecutionResponse,
} from '@gyblos/protocol/free-execution';

import type { GenerationHold } from './control-readiness';
import type { FreeLease, FreePolicy } from './policy-free';

const FREE_WINDOW_ERRORS = {
  timeout: () => new FreeExecutionError(FREE_EXECUTION_CODES.TIMEOUT),
  cancelled: () => new FreeExecutionError(FREE_EXECUTION_CODES.CANCELLED),
};

interface FreeSlotOptions extends Pick<GenerationHold, 'engine' | 'readiness'> {
  now: () => number;
  reserve?: () => GenerationHold | undefined;
}

async function withFreeSlot<Options extends FreeSlotOptions, Result>(
  options: Options,
  run: (held: Options) => Promise<Result>,
): Promise<Result> {
  if (!options.reserve) return run(options);
  const hold = options.reserve();
  if (!hold) throw new FreeExecutionError(FREE_EXECUTION_CODES.BUSY);
  const { engine, readiness } = hold;
  try {
    return await run({ ...options, engine, readiness });
  } finally {
    hold.release();
  }
}

export function runFreeAdmitted<Options extends FreeSlotOptions>(
  policy: FreePolicy,
  request: FreeExecutionRequest,
  inputTokens: number,
  options: Options,
  signal: AbortSignal,
  // Resolves only with a result: it reports its own success telemetry before the policy finishes.
  generate: (
    signal: AbortSignal,
    confirm: () => void,
    held: Options,
  ) => Promise<FreeExecutionResponse>,
): Promise<FreeExecutionResponse> {
  return withFreeSlot(options, async (held) => {
    const { now } = options;
    const permit = await policy.admit(request, { inputTokens, now: now() });
    const nothing = { inputTokens, outputTokens: 0, completed: false };
    const run = await runAdmittedExecution<
      FreeLease,
      undefined,
      FreeExecutionResponse
    >({
      policy,
      permit,
      now,
      signal,
      errors: FREE_WINDOW_ERRORS,
      open: (window) => ({
        generate: () => generate(window.signal, permit.state.confirm, held),
        measure: (generated) => {
          const result = 'value' in generated && generated.value.result;
          return result && result.finishReason !== ENGINE_DONE_REASONS.LENGTH
            ? { ...result.usage, completed: true }
            : nothing;
        },
      }),
      nothing,
    });
    if ('error' in run.generated) throw run.generated.error;
    return run.generated.value;
  });
}
