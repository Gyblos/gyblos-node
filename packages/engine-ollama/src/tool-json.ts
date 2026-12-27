import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';

import { MODEL_LIMITS } from './constants';
import { TokenizerError } from './tokenizer-error';

function checkValue(
  value: unknown,
  check: (text: string) => void,
  depth: number,
) {
  if (depth > MODEL_LIMITS.maxToolJsonDepth)
    throw new TokenizerError(
      ENGINE_ERROR_CODES.REJECTED,
      'Unsupported content for the chat template.',
    );
  if (typeof value === 'string') check(value);
  else if (Array.isArray(value))
    for (const item of value) checkValue(item, check, depth + 1);
  else if (value && typeof value === 'object')
    for (const [key, item] of Object.entries(value)) {
      check(key);
      checkValue(item, check, depth + 1);
    }
}

export function checkedToolJson(
  json: string,
  check: (text: string) => void,
): unknown {
  const value: unknown = JSON.parse(json);
  checkValue(value, check, 0);
  return value;
}
