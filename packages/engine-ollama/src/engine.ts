// Adapts the Ollama client to the protocol Engine port: a conversation, digest identity, recountable usage.
import type { Engine } from '@gyblos/protocol/engine';

import { MODEL } from './constants';
import { createOllama, type OllamaOptions } from './index';

export function createOllamaEngine(
  base: string,
  fetchImpl: typeof fetch = fetch,
  options: OllamaOptions = {},
): Engine {
  const adapter = createOllama(base, fetchImpl, options);
  return {
    capabilities: () => ({
      reportsUsage: true,
      logprobs: false,
      cancellable: true,
      recountable: true,
      modelIdentity: 'digest',
    }),
    async describe() {
      await adapter.assertModel();
      return {
        name: MODEL.name,
        digest: MODEL.digest,
        contextTokens: adapter.contextTokens,
      };
    },
    // The pinned Qwen3 template has a tool branch, rendered and read back here.
    supportsTools: () => true,
    async generate(input) {
      let cachedInputTokens: number | undefined;
      const result = await adapter.generate({
        ...input,
        onCachedInput(tokens) {
          cachedInputTokens = tokens;
          input.onCachedInput?.(tokens);
        },
      });
      return {
        text: result.text,
        finishReason: result.doneReason,
        ...(result.toolCalls ? { toolCalls: result.toolCalls } : {}),
        ...(result.uncounted ? { uncounted: result.uncounted } : {}),
        usage: {
          inputTokens: result.usage.prompt_eval_count,
          ...(cachedInputTokens !== undefined && { cachedInputTokens }),
          outputTokens: result.usage.eval_count,
          totalDurationNs: result.usage.total_duration,
          loadDurationNs: result.usage.load_duration,
          inputDurationNs: result.usage.prompt_eval_duration,
          outputDurationNs: result.usage.eval_duration,
        },
      };
    },
  };
}
