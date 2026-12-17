// Deterministic recounted engine injected only by verification; never loads artifacts or contacts a provider.
import { MODEL } from '@gyblos/engine-ollama/model';
import {
  REMOTE_READINESS,
  type PreparedEngine,
} from '@gyblos/node/engine-factory';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
  MODEL_IDENTITIES,
  MODEL_IDS,
} from '@gyblos/protocol/constants';
import { EngineError, type ChatTokenizer } from '@gyblos/protocol/engine';

import { PAID_ACCEPTANCE } from './paid-acceptance-constants';

export const paidAcceptanceMeter: ChatTokenizer = {
  input: () => PAID_ACCEPTANCE.inputTokens,
  chat: () => PAID_ACCEPTANCE.inputTokens,
  count: (text) => [...text].length,
};
export const depletingConversation = () => ({
  meter: paidAcceptanceMeter,
  observe: () => {},
  maxTokens: PAID_ACCEPTANCE.depletingMaxTokens,
  contextTokens: PAID_ACCEPTANCE.depletingContextTokens,
});
export function paidAcceptanceEngine() {
  let attempts = 0;
  let cancellations = 0;
  let failure = false;
  let interrupted = false;
  let held = false;
  let release = () => {};
  const create = (): PreparedEngine => ({
    selection: {
      modelId: MODEL_IDS.QWEN3_0_6B,
      variant: null,
      quantization: MODEL.quantization,
    },
    readiness: REMOTE_READINESS,
    metering: {
      mode: CONTROL_METERING_MODES.RECOUNTED,
      tokenizer: async () => paidAcceptanceMeter,
    },
    engine: {
      capabilities: () => ({
        reportsUsage: true,
        logprobs: false,
        cancellable: true,
        recountable: true,
        modelIdentity: MODEL_IDENTITIES.NAME_ONLY,
      }),
      describe: async () => ({
        name: 'synthetic-paid-model',
        contextTokens: 512,
      }),
      async generate(input) {
        attempts++;
        if (failure) throw new EngineError(ENGINE_ERROR_CODES.UNAVAILABLE);
        if (interrupted) {
          interrupted = false;
          await input.onText?.(PAID_ACCEPTANCE.interruptedText);
          throw new EngineError(ENGINE_ERROR_CODES.INTERRUPTED);
        }
        await input.onText?.(PAID_ACCEPTANCE.text);
        if (held) {
          held = false;
          await new Promise<void>((resolve, reject) => {
            const stop = () => {
              cancellations++;
              reject(input.signal?.reason);
            };
            release = () => {
              input.signal?.removeEventListener('abort', stop);
              resolve();
            };
            input.signal?.addEventListener('abort', stop, { once: true });
            if (input.signal?.aborted) stop();
          });
        }
        return {
          text: PAID_ACCEPTANCE.text,
          usage: {
            inputTokens: 99,
            outputTokens: 99,
            totalDurationNs: 0,
            loadDurationNs: 0,
            inputDurationNs: 0,
            outputDurationNs: 0,
          },
          finishReason: ENGINE_DONE_REASONS.STOP,
        };
      },
    },
  });
  return {
    create,
    cancellations: () => cancellations,
    attempts: () => attempts,
    fail(value: boolean) {
      failure = value;
    },
    interrupt() {
      interrupted = true;
    },
    hold() {
      held = true;
    },
    release: () => release(),
  };
}
