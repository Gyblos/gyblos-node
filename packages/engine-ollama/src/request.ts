import { HTTP_STATUS } from '@gyblos/config';
import { statusFailure } from '@gyblos/core/engine-failures';
import {
  ENGINE_ERROR_CODES,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import { EngineError, type EngineInput } from '@gyblos/protocol/engine';
import { optionValues } from '@gyblos/protocol/request-options';

import { GENERATION } from './constants';
import { MODEL } from './model';
import { servedSchema } from './schema-size';

const OLLAMA_JSON = 'json';
const FIXED_ANSWER = {
  temperature: GENERATION.temperature,
  seed: GENERATION.seed,
} as const;
const asksForSampling = (options: EngineInput['options']) =>
  options?.temperature !== undefined || options?.top_p !== undefined;

function formatFields(options: EngineInput['options']) {
  const format = options?.response_format;
  if (!format) return {};
  return {
    format:
      format.type === REQUEST_OPTIONS.JSON_SCHEMA
        ? servedSchema(format.schema)
        : OLLAMA_JSON,
  };
}

export const generationFailure = (status: number, { options }: EngineInput) =>
  status === HTTP_STATUS.internalServerError &&
  options?.response_format?.type === REQUEST_OPTIONS.JSON_SCHEMA
    ? new EngineError(ENGINE_ERROR_CODES.REJECTED)
    : statusFailure(status);

export const generateBody = (
  prompt: string,
  { maxTokens, options }: EngineInput,
  contextTokens: number,
) =>
  JSON.stringify({
    model: MODEL.name,
    prompt,
    raw: true,
    stream: true,
    keep_alive: GENERATION.keepAlive,
    ...formatFields(options),
    options: {
      ...(asksForSampling(options) ? {} : FIXED_ANSWER),
      ...optionValues(options),
      num_predict: maxTokens,
      num_ctx: contextTokens,
    },
  });
