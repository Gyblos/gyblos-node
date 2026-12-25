import {
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';

import { BUDGET_LEVELS, effortLevel } from './chat-constants';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}
function budgetLevel(value: unknown): ReasoningLevel | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
    return undefined;
  if (value <= BUDGET_LEVELS.lowTokens) return REASONING_LEVELS.LOW;
  if (value <= BUDGET_LEVELS.mediumTokens) return REASONING_LEVELS.MEDIUM;
  return REASONING_LEVELS.HIGH;
}
export function requestedReasoning(body: unknown) {
  const row = object(body);
  const thinking = object(row.thinking);
  const options = object(row.reasoning);
  const thinks = thinking.type === 'enabled' || thinking.type === 'adaptive';
  const reasoning =
    thinking.type === 'disabled' || options.enabled === false
      ? REASONING_LEVELS.OFF
      : (effortLevel(object(row.output_config).effort) ??
        effortLevel(row.reasoning_effort) ??
        effortLevel(options.effort) ??
        budgetLevel(thinks ? thinking.budget_tokens : options.max_tokens) ??
        (thinks || options.enabled === true
          ? REASONING_LEVELS.MEDIUM
          : undefined));
  return {
    ...(reasoning && { reasoning }),
    ...((options.exclude === true || thinking.display === 'omitted') && {
      excludeReasoning: true,
    }),
  };
}
