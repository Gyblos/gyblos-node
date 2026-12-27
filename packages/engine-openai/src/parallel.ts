import { boundedText } from '@gyblos/core/engine-http';
import { jsonFields, providerRoute } from '@gyblos/core/engine-provider';

import {
  OPENAI_LIMITS,
  OPENAI_PARALLEL_SOURCES,
  OPENAI_TIMEOUTS,
} from './constants';
import { authorization, type OpenAiEngineSettings } from './engine';

export async function openAiParallelRequests(
  settings: Pick<OpenAiEngineSettings, 'base' | 'apiKey'>,
  fetchImpl: typeof fetch,
): Promise<number | undefined> {
  for (const { route, field } of OPENAI_PARALLEL_SOURCES) {
    try {
      const response = await fetchImpl(providerRoute(settings.base, route), {
        redirect: 'error',
        headers: authorization(settings),
        signal: AbortSignal.timeout(OPENAI_TIMEOUTS.parallelMs),
      });
      if (!response.ok) {
        await response.body?.cancel();
        continue;
      }
      const value = jsonFields(
        await boundedText(response, OPENAI_LIMITS.parallelBytes),
      )[field];
      if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
        return value;
    } catch {
      continue;
    }
  }
  return undefined;
}
