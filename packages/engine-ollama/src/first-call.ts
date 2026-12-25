import type { EngineInput } from '@gyblos/protocol/engine';
import { asksOneToolCall } from '@gyblos/protocol/request-options';
import { TOOL_CALLS_DONE, type ToolDefinition } from '@gyblos/protocol/tools';

import { firstCallBeforeAnother } from './tool-template';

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

export function cutAtSecondCall(
  raw: string,
  input: Pick<EngineInput, 'options'>,
  tools: readonly ToolDefinition[] | undefined,
) {
  if (!tools || !asksOneToolCall(input)) return undefined;
  const first = firstCallBeforeAnother(raw, tools);
  return first && { ...first, ...FIRST_CALL_ENDED };
}
