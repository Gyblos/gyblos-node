import type { EngineInput } from '@gyblos/protocol/engine';
import { asksOneToolCall } from '@gyblos/protocol/request-options';
import { TOOL_CALLS_DONE, type ToolDefinition } from '@gyblos/protocol/tools';

import { createSecondCallScanner, parseToolOutput } from './tool-template';

const FIRST_CALL_ENDED = {
  usage: {
    prompt_eval_count: 0,
    eval_count: 0,
    total_duration: 0,
    load_duration: 0,
    prompt_eval_duration: 0,
    eval_duration: 0,
  },
  uncounted: true,
  done: true,
  doneReason: TOOL_CALLS_DONE,
} as const;

export function createSecondCallCut(
  input: Pick<EngineInput, 'options'>,
  tools: readonly ToolDefinition[] | undefined,
) {
  const scan =
    tools && asksOneToolCall(input) ? createSecondCallScanner() : undefined;
  return (fragment: string, text: string) => {
    const next = scan?.(fragment);
    if (next === undefined || !tools) return undefined;
    const first = parseToolOutput(text.slice(0, next), tools);
    return first && { ...first, ...FIRST_CALL_ENDED };
  };
}
