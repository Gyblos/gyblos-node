import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import type { FreeExecutionResult } from '@gyblos/protocol/free-execution';
import type { RequestOptions } from '@gyblos/protocol/request-options';

export const BROKEN_JSON_SELLER = {
  stopMs: 3_600_000,
  remembered: 4096,
} as const;

function isJson(text: string) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export function createBrokenJsonSellers(now: () => number = Date.now) {
  const noted = new Map<string, number>();
  const remember = (nodeId: string) => {
    noted.delete(nodeId);
    const oldest = noted.keys().next();
    if (noted.size >= BROKEN_JSON_SELLER.remembered && !oldest.done)
      noted.delete(oldest.value);
    noted.set(nodeId, now());
  };
  return {
    has(nodeId: string) {
      const passed = now() - (noted.get(nodeId) ?? -Infinity);
      return passed >= 0 && passed < BROKEN_JSON_SELLER.stopMs;
    },
    note<Result extends Pick<FreeExecutionResult, 'text' | 'finishReason'>>(
      nodeId: string,
      { options }: { options?: RequestOptions },
      result: Result,
    ) {
      if (
        options?.response_format &&
        result.finishReason === ENGINE_DONE_REASONS.STOP &&
        !isJson(result.text)
      )
        remember(nodeId);
      return result;
    },
  };
}
export type BrokenJsonSellers = ReturnType<typeof createBrokenJsonSellers>;
