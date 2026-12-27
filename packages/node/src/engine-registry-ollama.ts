// The Ollama engine plugin: refuses offers it cannot serve (model, then engine, then reasoning) and builds
// the engine at the offer's literal loopback URL with recounted metering and the pinned warmup policy.
// The seller runs Ollama itself; the daemon never starts it.
import { isLocalOllamaUrl } from '@gyblos/engine-ollama';
import {
  MODEL_LIMITS,
  READINESS_GENERATION,
} from '@gyblos/engine-ollama/constants';
import { createOllamaEngine } from '@gyblos/engine-ollama/engine';
import { MODEL } from '@gyblos/engine-ollama/model';
import {
  CONTROL_METERING_MODES,
  MODEL_CLASSIFICATIONS,
} from '@gyblos/protocol/constants';

import { modelTokenizer } from './artifacts';
import { NODE_ERROR_CODES } from './constants';
import type {
  EngineFactory,
  EngineReadinessPolicy,
  SellerEngineOffer,
} from './engine-factory';
import { SERVED_OFFER } from './seller-offer';

export const OLLAMA_READINESS = {
  warmup: {
    prompt: READINESS_GENERATION.prompt,
    maxTokens: READINESS_GENERATION.maxTokens,
  },
  residencyMs: READINESS_GENERATION.residencyMs,
  // The seller's own Ollama shares this machine's memory.
  localResources: true,
} as const satisfies EngineReadinessPolicy;

// The listed selection for a model served through Ollama: the pinned quantization, no variant.
export function ollamaSelection(modelId: string) {
  return { modelId, variant: null, quantization: MODEL.quantization };
}

function refuse(offer: SellerEngineOffer) {
  const { model, engine, reasoning } = offer;
  // This adapter pins one Ollama model by digest; other Qwen3 sizes run behind its openai-compatible API.
  if (
    model.kind !== MODEL_CLASSIFICATIONS.CATALOG ||
    model.id !== SERVED_OFFER.modelId
  )
    return NODE_ERROR_CODES.SELLER_OFFER_MODEL_UNSUPPORTED;
  if (
    // The adapter's own rule; names such as localhost or host.docker.internal wait for gyblos init.
    !isLocalOllamaUrl(engine.url) ||
    engine.apiKeyEnv !== undefined ||
    (engine.contextTokens !== undefined &&
      (engine.contextTokens < MODEL_LIMITS.minContextTokens ||
        engine.contextTokens > MODEL_LIMITS.maxContextTokens)) ||
    (engine.upstreamModel !== undefined && engine.upstreamModel !== MODEL.name)
  )
    return NODE_ERROR_CODES.SELLER_OFFER_ENGINE_UNSUPPORTED;
  const served: readonly string[] = SERVED_OFFER.reasoning;
  if (!reasoning.length || reasoning.some((level) => !served.includes(level)))
    return NODE_ERROR_CODES.SELLER_OFFER_REASONING_UNSUPPORTED;
  return undefined;
}

export const OLLAMA_ENGINE_FACTORY: EngineFactory = {
  refuse,
  create: (offer, { fetch, environment }) => ({
    engine: createOllamaEngine(
      offer.engine.url,
      fetch,
      offer.engine.contextTokens === undefined
        ? {}
        : { contextTokens: offer.engine.contextTokens },
    ),
    selection: ollamaSelection(offer.model.id),
    metering: {
      mode: CONTROL_METERING_MODES.RECOUNTED,
      tokenizer: () => modelTokenizer(environment, offer.model.id),
    },
    readiness: OLLAMA_READINESS,
  }),
};
