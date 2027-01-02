import { textTokenBounds } from '@gyblos/core/text-tokens';
import { canonicalJson } from '@gyblos/protocol';
import {
  BATCH_METHODS,
  batchFail,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import type { EngineInput, RunningUsage } from '@gyblos/protocol/engine';
import type {
  InferenceBuildInput,
  InferenceResult,
} from '@gyblos/protocol/inference';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { cacheUsageEnabled } from '@gyblos/protocol/pricing-v2';
import type { SessionStopTarget } from '@gyblos/protocol/session-stop';

import { STOPPED_ENGINE_GRACE_MS } from './constants';
import {
  createDeclaredEstimate,
  outputUnits,
  type DeclaredEstimate,
  type Delivered,
} from './declared-estimate';
import {
  boundDeclaredUsage,
  deliveredParts,
  withReads,
} from './declared-usage';
import type { FreeMeter } from './free-meter';

type Deliver = (deliver: () => Promise<void>) => Promise<void>;

function engineStop(halt: AbortSignal) {
  let timer: NodeJS.Timeout | undefined;
  let settle = () => {};
  const waited = new Promise<undefined>((resolve) => {
    settle = () => resolve(undefined);
  });
  const stop = () => {
    timer = setTimeout(settle, STOPPED_ENGINE_GRACE_MS);
  };
  halt.addEventListener('abort', stop, { once: true });
  return {
    waited,
    clear() {
      halt.removeEventListener('abort', stop);
      clearTimeout(timer);
    },
  };
}

export async function generateUntilStopped<T>(options: {
  signal: AbortSignal;
  halt?: AbortSignal;
  generate(signal: AbortSignal, deliver: Deliver): Promise<T>;
  stopped(): T;
}): Promise<T> {
  const { signal, halt, generate } = options;
  if (!halt) return generate(signal, (deliver) => deliver());
  if (halt.aborted) return options.stopped();
  let delivering: Promise<void> | undefined;
  const unlessStopped = (error: unknown) => {
    if (!halt.aborted) throw error;
    return undefined;
  };
  const engine = engineStop(halt);
  try {
    const complete = await Promise.race([
      generate(AbortSignal.any([signal, halt]), (deliver) => {
        halt.throwIfAborted();
        delivering = deliver();
        return delivering;
      }).then((value) => ({ value }), unlessStopped),
      engine.waited,
    ]);
    if (complete) return complete.value;
    await delivering?.catch((error: unknown) => {
      if (error !== halt.reason) throw error;
    });
    signal.throwIfAborted();
    return options.stopped();
  } finally {
    engine.clear();
  }
}

const UNREPORTED = {
  inputTokens: 0,
  outputTokens: 0,
  totalDurationNs: 0,
  loadDurationNs: 0,
  inputDurationNs: 0,
  outputDurationNs: 0,
} as const;

const boundsOf = (answer: Delivered) =>
  textTokenBounds(deliveredParts(answer).join(''));

function receivedTokens(count: number, answer: Delivered) {
  const { likely, credible } = boundsOf(answer);
  return count > credible ? likely : count;
}

export function runningUsage(delivered: () => Delivered) {
  const last: Pick<RunningUsage, 'inputTokens' | 'firstCallTokens'> = {};
  const start = { tokens: 0, text: 0, reasoning: 0 };
  let before = start;
  let counted = start;
  let ahead = 0;
  let reads: number | undefined;
  return {
    onCachedInput(tokens: number) {
      reads = tokens;
    },
    reads(
      { options, prices }: Pick<InferenceOfferV2, 'options' | 'prices'>,
      inputTokens: number,
    ) {
      if (!cacheUsageEnabled({ options })) return {};
      const discounted = prices.cachedInputAtomicPerMtok !== undefined;
      return withReads(
        reads ?? (discounted ? inputTokens : undefined),
        inputTokens,
      );
    },
    onRunningUsage(usage: RunningUsage) {
      reads = usage.cachedInputTokens ?? reads;
      if (usage.inputTokens) last.inputTokens = usage.inputTokens;
      if (usage.firstCallTokens) last.firstCallTokens = usage.firstCallTokens;
      const { outputTokens = 0 } = usage;
      const { text, reasoning = '' } = delivered();
      if (!outputTokens || !(text || reasoning)) return;
      if (counted === start)
        ahead =
          outputTokens - receivedTokens(outputTokens, { text, reasoning });
      const tokens = outputTokens - ahead;
      if (tokens <= counted.tokens) return;
      before = counted;
      counted = { tokens, text: text.length, reasoning: reasoning.length };
    },
    usage(
      estimate: DeclaredEstimate,
      input: InferenceBuildInput,
      answer?: Delivered,
    ) {
      const now = answer ?? delivered();
      const between = (from: typeof start, to?: typeof start) => ({
        text: now.text.slice(from.text, to?.text),
        reasoning: now.reasoning?.slice(from.reasoning, to?.reasoning) ?? '',
      });
      const uncounted = { ...between(counted), toolCalls: now.toolCalls };
      const inputTokens = last.inputTokens ?? estimate.input(input);
      const { firstCallTokens } = last;
      if (firstCallTokens && now.toolCalls)
        return {
          inputTokens,
          outputTokens: receivedTokens(firstCallTokens, now),
        };
      const inParts =
        Math.min(
          before.tokens +
            receivedTokens(
              counted.tokens - before.tokens,
              between(before, counted),
            ),
          boundsOf(between(start, counted)).credible,
        ) +
        Math.min(
          estimate.output(outputUnits(uncounted)),
          boundsOf(uncounted).credible,
        );
      return {
        inputTokens,
        outputTokens: now.toolCalls
          ? Math.max(
              inParts,
              Math.min(counted.tokens + ahead, boundsOf(now).likely),
            )
          : inParts,
      };
    },
  };
}

export function uncountedAnswer(
  live: { estimate?: DeclaredEstimate; model: { contextTokens: number } },
  input: InferenceBuildInput,
  running: ReturnType<typeof runningUsage>,
) {
  let counted = true;
  return {
    counted: () => counted,
    usage(answer: Delivered) {
      counted = false;
      const usage = boundDeclaredUsage(input, {
        ...answer,
        usage: running.usage(
          live.estimate ?? createDeclaredEstimate(),
          input,
          answer,
        ),
      });
      if (!usage) return undefined;
      const room = live.model.contextTokens - usage.outputTokens;
      return {
        ...usage,
        inputTokens: Math.max(1, Math.min(usage.inputTokens, room)),
      };
    },
  };
}

export function uncountedFreeAnswer(
  live: Parameters<typeof uncountedAnswer>[0],
  input: InferenceBuildInput,
  forward: EngineInput['onRunningUsage'],
) {
  const running = runningUsage(() => ({ text: '' }));
  const { counted, usage } = uncountedAnswer(live, input, running);
  let firstCallTokens: number | undefined;
  return {
    counted,
    reads: running.reads,
    onCachedInput: running.onCachedInput,
    usage({ reasoning, ...answer }: Delivered) {
      if (!reasoning) running.onRunningUsage({ firstCallTokens });
      return usage(answer);
    },
    onRunningUsage(reported: RunningUsage) {
      firstCallTokens = reported.firstCallTokens;
      const { inputTokens, cachedInputTokens } = reported;
      running.onRunningUsage({ inputTokens, cachedInputTokens });
      forward?.(reported);
    },
  };
}

export function stoppedResult(
  live: { meter: FreeMeter; estimate?: DeclaredEstimate },
  input: InferenceBuildInput,
  inputTokens: number,
  delivered: Pick<Delivered, 'text' | 'reasoning'>,
  running: ReturnType<typeof runningUsage>,
  offer?: Parameters<typeof running.reads>[0],
  timedOut?: Error,
): InferenceResult {
  if (!delivered.text && !delivered.reasoning)
    return batchFail(SESSION_CODES.REQUEST_DECLINED);
  const usage =
    live.meter.mode === CONTROL_METERING_MODES.DECLARED
      ? boundDeclaredUsage(input, {
          ...delivered,
          usage: running.usage(
            live.estimate ?? createDeclaredEstimate(),
            input,
          ),
        })
      : live.meter.usage(
          delivered.text,
          UNREPORTED,
          inputTokens,
          undefined,
          delivered.reasoning,
        );
  if (!usage) return batchFail(SESSION_CODES.REQUEST_DECLINED);
  return {
    text: delivered.text,
    ...(delivered.reasoning ? { reasoning: delivered.reasoning } : {}),
    usage: {
      ...usage,
      ...(offer && running.reads(offer, usage.inputTokens)),
    },
    finishReason: timedOut
      ? ENGINE_DONE_REASONS.LENGTH
      : ENGINE_DONE_REASONS.STOP,
  };
}

const keyOf = (peer: string, { channelId, requestId }: SessionStopTarget) =>
  canonicalJson([peer, channelId, requestId]);

export function createSellerStops() {
  const running = new Map<string, { peer: string; halt: AbortController }>();
  return {
    running: (peer: string) =>
      [...running.values()].some((current) => current.peer === peer),
    stop(target: SessionStopTarget, peer: string) {
      const current = running.get(keyOf(peer, target));
      current?.halt.abort();
      return current !== undefined;
    },
    async run<T>(
      request: BatchChannelRequest,
      peer: string,
      work: (halt?: AbortSignal) => Promise<T>,
    ) {
      if (request.method !== BATCH_METHODS.EXECUTE) return work();
      const key = keyOf(peer, request.params);
      if (running.has(key)) return batchFail(SESSION_CODES.BUSY);
      const halt = new AbortController();
      running.set(key, { peer, halt });
      try {
        return await work(halt.signal);
      } finally {
        running.delete(key);
      }
    },
  };
}
