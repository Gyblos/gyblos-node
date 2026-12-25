import type { SellerRequest } from '@gyblos/core/seller-selection';
import {
  REQUEST_OPTION_VALUES,
  REQUEST_OPTIONS,
  type NumericRequestOption,
  type RequestOption,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { inferenceNeedsTools } from '@gyblos/protocol/inference';
import {
  NUMERIC_OPTIONS,
  requestedOptions,
  type RequestOptions,
} from '@gyblos/protocol/request-options';
import { TOOL_CHOICES } from '@gyblos/protocol/tools';

import { FREE_CHAT_DETAILS } from './chat-constants';
import { FIELD_USES, REQUEST_FIELDS, type ChatFormat } from './chat-fields';
import { invalidChat } from './free-chat-error';

export type OptionInput = FreeExecutionBuildInput & {
  preferred?: readonly RequestOption[];
};

type Row = Readonly<Record<string, unknown>>;
function optionNumber(name: NumericRequestOption, value: unknown) {
  const { minimum, maximum, scale } = REQUEST_OPTION_VALUES[name];
  const amount = typeof value === 'number' ? value * scale : Number.NaN;
  if (scale === 1 && !Number.isSafeInteger(amount))
    throw invalidChat(
      name,
      FREE_CHAT_DETAILS.wholeOption(name, minimum, maximum),
    );
  if (!(amount >= minimum && amount <= maximum))
    throw invalidChat(
      name,
      FREE_CHAT_DETAILS.option(name, minimum / scale, maximum / scale),
    );
  return Math.round(amount);
}

const oneCall = (
  { parallel_tool_calls: parallel, tool_choice: choice }: Row,
  { tools, toolChoice }: Pick<OptionInput, 'tools' | 'toolChoice'>,
) =>
  tools !== undefined &&
  toolChoice !== TOOL_CHOICES.NONE &&
  (parallel === false ||
    (typeof choice === 'object' &&
      choice !== null &&
      'disable_parallel_tool_use' in choice &&
      choice.disable_parallel_tool_use === true));

export function optionInput(
  row: Row,
  format: ChatFormat,
  asked: Pick<OptionInput, 'tools' | 'toolChoice'>,
): Pick<OptionInput, 'options' | 'preferred'> {
  const options: RequestOptions = oneCall(row, asked)
    ? { [REQUEST_OPTIONS.PARALLEL_TOOL_CALLS]: false }
    : {};
  const preferred: RequestOption[] = [];
  for (const name of NUMERIC_OPTIONS) {
    const rule = REQUEST_FIELDS[name]?.[format];
    const value = row[name];
    if (!rule || value === undefined || value === null) continue;
    const number = optionNumber(name, value);
    if (value === rule.neutral) continue;
    options[name] = number;
    if (rule.use === FIELD_USES.PREFERRED) preferred.push(name);
  }
  return requestedOptions({ options }).length
    ? { options, ...(preferred.length && { preferred }) }
    : {};
}

export type QuestionNeeds = Pick<
  SellerRequest,
  'tools' | 'inputTokens' | 'optionNeeds'
>;
export function questionNeeds({
  preferred = [],
  ...input
}: OptionInput): Pick<QuestionNeeds, 'tools' | 'optionNeeds'> {
  const wanted = requestedOptions(input);
  return {
    ...(inferenceNeedsTools(input) && { tools: true }),
    ...(wanted.length && {
      optionNeeds: {
        wanted,
        required: wanted.filter((name) => !preferred.includes(name)),
      },
    }),
  };
}

export function servedOptions(
  input: OptionInput,
  offer: Pick<InferenceOfferV2, 'options'>,
): FreeExecutionBuildInput {
  if (!input.options) return input;
  const { options, preferred = [], ...rest } = input;
  const kept = requestedOptions(input).filter(
    (name) => offer.options?.includes(name) || !preferred.includes(name),
  );
  return kept.length
    ? {
        ...rest,
        options: Object.fromEntries(kept.map((name) => [name, options[name]])),
      }
    : rest;
}
