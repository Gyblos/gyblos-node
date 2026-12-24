import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  MODEL_IDS,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';

import type { batchOfferFixture } from './batch-iroh-offer';

export const PRICES = {
  inputAtomicPerMtok: '1000000',
  outputAtomicPerMtok: '1000000',
};
export const DECLARED_SELECTION = {
  modelId: MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
  variant: null,
  quantization: null,
} as const;
export const DECLARED_MODEL = {
  name: 'synthetic-declared',
  digest: 'sha256:synthetic',
  contextTokens: 2048,
} as const;

export const DECLARED: Partial<InferenceOfferV2> = {
  meteringMode: CONTROL_METERING_MODES.DECLARED,
  prices: PRICES,
  maxTokens: 100,
  selection: DECLARED_SELECTION,
  model: DECLARED_MODEL,
};

export function declaredSeller(
  outputTokens: number,
  text = 'hola mundo',
  reasoningTokens?: number,
) {
  return (offers: Awaited<ReturnType<typeof batchOfferFixture>>) => {
    offers.live.meter = DECLARED_METER;
    offers.live.meteringMode = CONTROL_METERING_MODES.DECLARED;
    offers.live.selection = DECLARED_SELECTION;
    offers.live.model = DECLARED_MODEL;
    offers.live.offer = {
      ...offers.live.offer,
      modelId: DECLARED_SELECTION.modelId,
      prices: PRICES,
    } as typeof offers.live.offer;
    offers.generate(async (input) => {
      await input.onText?.(text);
      return {
        text,
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: {
          inputTokens: 7,
          outputTokens,
          ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
          totalDurationNs: 0,
          loadDurationNs: 0,
          inputDurationNs: 0,
          outputDurationNs: 0,
        },
      };
    });
  };
}
export const inputFor =
  (maxTokens: number) => (offers: { input: { messages: unknown[] } }) =>
    ({
      ...offers.input,
      maxTokens,
    }) as never;
export const input = inputFor(100);
export const LONG: Partial<InferenceOfferV2> = {
  ...DECLARED,
  maxTokens: 400,
  maxAtomic: '1000',
};
