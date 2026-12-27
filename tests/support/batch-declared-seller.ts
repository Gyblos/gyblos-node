import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  MODEL_IDS,
  type EngineDoneReason,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import type { BatchChannelService } from '@gyblos/transport-iroh/batch-server';

import { blockProduct } from './batch-block-product';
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

export function useDeclaredModel(
  offers: Pick<Awaited<ReturnType<typeof batchOfferFixture>>, 'live'>,
) {
  offers.live.selection = DECLARED_SELECTION;
  offers.live.model = DECLARED_MODEL;
  offers.live.offer = {
    ...offers.live.offer,
    modelId: DECLARED_SELECTION.modelId,
  };
}

export const PROSE =
  'The seller sent the whole answer in one piece, and the buyer read each word of it before it paid. '
    .repeat(4)
    .slice(0, 300);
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
  finishReason: EngineDoneReason = ENGINE_DONE_REASONS.STOP,
  inputTokens = 7,
) {
  return (offers: Awaited<ReturnType<typeof batchOfferFixture>>) => {
    offers.live.meter = DECLARED_METER;
    offers.live.meteringMode = CONTROL_METERING_MODES.DECLARED;
    useDeclaredModel(offers);
    Object.assign(offers.live.offer, { prices: PRICES });
    offers.generate(async (input) => {
      if (text) await input.onText?.(text);
      return {
        text,
        finishReason,
        usage: {
          inputTokens,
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
export const PADDED = PROSE.repeat(4);
export function deliversOnly(
  service: Pick<BatchChannelService, 'exchange'>,
  text: string,
) {
  const exchange = service.exchange.bind(service);
  service.exchange = async (request, peer, signal, onDelta, ...tail) => {
    let sent = false;
    const reply = await exchange(
      request,
      peer,
      signal,
      onDelta &&
        (async (_padded, event) => {
          if (!sent) await onDelta(text, event);
          sent = true;
        }),
      ...tail,
    );
    if ('value' in reply && 'text' in reply.value) reply.value.text = text;
    return reply;
  };
}
export async function paddedProduct(
  options: Parameters<typeof blockProduct>[0],
  text = PROSE,
) {
  const f = await blockProduct({
    offer: declaredSeller(300, PADDED),
    declared: true,
    ...options,
  });
  deliversOnly(f.service, text);
  return f;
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
