import {
  REASONING_LEVELS,
  THINKING_BUDGETS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';

import { FREE_CHAT_DETAILS } from './constants';
import { invalidChat } from './free-chat-error';

function unsupported(): never {
  throw invalidChat('reasoning', FREE_CHAT_DETAILS.unsupported('reasoning'));
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return unsupported();
  return Object.fromEntries(Object.entries(value));
}
function effort(value: unknown): ReasoningLevel {
  if (value === 'none') return REASONING_LEVELS.OFF;
  return (
    Object.values(REASONING_LEVELS).find((level) => level === value) ??
    unsupported()
  );
}
function budget(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
    return unsupported();
  if (value <= THINKING_BUDGETS.low) return REASONING_LEVELS.LOW;
  if (value <= THINKING_BUDGETS.medium) return REASONING_LEVELS.MEDIUM;
  return REASONING_LEVELS.HIGH;
}
export function requestedReasoning(body: unknown) {
  const row = object(body);
  const levels: ReasoningLevel[] = [];
  if (row.reasoning_effort != null) levels.push(effort(row.reasoning_effort));
  if (row.thinking != null) {
    const thinking = object(row.thinking);
    if (thinking.type === 'disabled') levels.push(REASONING_LEVELS.OFF);
    else if (thinking.type === 'enabled' || thinking.type === 'adaptive') {
      levels.push(
        thinking.budget_tokens !== undefined
          ? budget(thinking.budget_tokens)
          : REASONING_LEVELS.MEDIUM,
      );
    } else unsupported();
  }
  const options = row.reasoning == null ? {} : object(row.reasoning);
  if (options.effort != null) levels.push(effort(options.effort));
  if (options.max_tokens != null) levels.push(budget(options.max_tokens));
  if (options.enabled === false) levels.push(REASONING_LEVELS.OFF);
  else if (options.enabled === true) {
    if (!levels.length) levels.push(REASONING_LEVELS.MEDIUM);
    if (levels.includes(REASONING_LEVELS.OFF)) unsupported();
  } else if (options.enabled != null) unsupported();
  if (options.exclude != null && typeof options.exclude !== 'boolean')
    unsupported();
  if (levels.some((level) => level !== levels[0])) unsupported();
  return {
    ...(levels[0] && { reasoning: levels[0] }),
    ...(options.exclude === true && { excludeReasoning: true }),
  };
}
