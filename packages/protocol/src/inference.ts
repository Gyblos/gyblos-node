// Canonical inference data and metering port shared across economic policies; no transport, SDK or storage.
import {
  INFERENCE_CODES,
  type ControlMeteringMode,
  type ReasoningLevel,
} from './constants';
import type { ModelSelection } from './control-types';
import type { EngineResult, EngineUsage } from './engine';
import type { RequestOptions } from './request-options';
import {
  hasToolTurns,
  TOOL_CHOICES,
  type ToolCall,
  type ToolChatMessage,
  type ToolChoice,
  type ToolDefinition,
  type ToolInput,
} from './tools';

export { INFERENCE_CODES } from './constants';

export type InferenceCode =
  (typeof INFERENCE_CODES)[keyof typeof INFERENCE_CODES];
export class InferenceError extends Error {
  constructor(readonly code: InferenceCode) {
    super(code);
    this.name = 'InferenceError';
  }
}
export interface InferenceBuildInput extends ToolInput {
  messages: readonly ToolChatMessage[];
  maxTokens: number;
  options?: RequestOptions;
}
export interface InferenceInput extends InferenceBuildInput {
  messages: ToolChatMessage[];
  selection: ModelSelection;
  reasoning: ReasoningLevel;
}
export type InferenceUsage = Pick<
  EngineUsage,
  'inputTokens' | 'outputTokens' | 'reasoningTokens' | 'cachedInputTokens'
>;
export interface InferenceResult extends Pick<
  EngineResult,
  'text' | 'finishReason' | 'toolCalls' | 'reasoning'
> {
  usage: InferenceUsage;
}
export interface InferenceMeter {
  mode: ControlMeteringMode;
  refunds: boolean;
  supportsToolCalls?: boolean;
  input(prompt: string): number;
  chat(
    messages: readonly ToolChatMessage[],
    tools?: readonly ToolDefinition[],
    toolChoice?: ToolChoice,
  ): number;
  streamed(text: string): number;
  stablePrefix?: import('./engine').RecountTokenizer['stablePrefix'];
  stablePrefixTracker?: import('./engine').RecountTokenizer['stablePrefixTracker'];
  streamCounter?: import('./engine').RecountTokenizer['streamCounter'];
  delivered(text: string, maxTokens: number): number;
  usage(
    text: string,
    reported: EngineUsage,
    inputTokens: number,
    calls?: readonly ToolCall[],
    reasoning?: string,
  ): InferenceUsage | undefined;
}

export const inferenceAllowsToolCalls = (input: InferenceBuildInput): boolean =>
  Boolean(input.tools) && input.toolChoice !== TOOL_CHOICES.NONE;

// One capability predicate for definitions and tool-result history, independent of pricing.
export const inferenceNeedsTools = (input: InferenceBuildInput): boolean =>
  Boolean(input.tools) || hasToolTurns(input.messages);
