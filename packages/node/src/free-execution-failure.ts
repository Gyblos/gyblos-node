import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import {
  FreeExecutionError,
  freeExecutionStop,
} from '@gyblos/protocol/free-execution';
import { INFERENCE_CODES, InferenceError } from '@gyblos/protocol/inference';

export function executionFailure(error: unknown, signal: AbortSignal) {
  if (signal.aborted) return { code: FREE_EXECUTION_CODES.CANCELLED };
  if (error instanceof FreeExecutionError)
    return { code: error.code, ...freeExecutionStop(error) };
  if (error instanceof InferenceError)
    return {
      code:
        error.code === INFERENCE_CODES.LIMIT
          ? FREE_EXECUTION_CODES.LIMIT
          : FREE_EXECUTION_CODES.INTERNAL,
    };
  return { code: FREE_EXECUTION_CODES.ENGINE };
}
