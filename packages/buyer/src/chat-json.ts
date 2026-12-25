import { REQUEST_OPTIONS } from '@gyblos/protocol/constants';
import {
  countedTools,
  parseRequestOptions,
  type ResponseFormat,
} from '@gyblos/protocol/request-options';
import { toolName } from '@gyblos/protocol/tools';

import { FREE_CHAT_DETAILS } from './chat-constants';
import { CHAT_FORMATS, type ChatFormat } from './chat-fields';
import { checkInputBytes } from './chat-messages';
import { absent, checked, isRow, shortened, type Row } from './chat-tools';
import type { FreeChatInput } from './free-chat';
import { invalidChat } from './free-chat-error';

const { JSON_OBJECT, JSON_SCHEMA } = REQUEST_OPTIONS;
const PLAIN_TEXT = 'text';
const UNNAMED_SCHEMA = 'response';
const JSON_WORD = /json/i;
const CURRENT_FIELD = 'output_config.format';
const EARLIER_FIELD = 'output_format';

const unsupported = (field: string) =>
  invalidChat(field, FREE_CHAT_DETAILS.unsupported(field));

export function askedFormat(row: Row, format: ChatFormat) {
  if (format === CHAT_FORMATS.CHAT)
    return { field: 'response_format', value: row.response_format };
  if (format === CHAT_FORMATS.RESPONSES)
    return {
      field: 'text.format',
      value: isRow(row.text) ? row.text.format : undefined,
    };
  const value = isRow(row.output_config) ? row.output_config.format : undefined;
  if (absent(value)) return { field: EARLIER_FIELD, value: row.output_format };
  return { field: CURRENT_FIELD, value };
}

function schemaFields(rest: Row, format: ChatFormat): Row | undefined {
  if (format === CHAT_FORMATS.RESPONSES) return rest;
  if (format === CHAT_FORMATS.CHAT) {
    const { json_schema: fields, ...others } = rest;
    return isRow(fields) && !Object.keys(others).length ? fields : undefined;
  }
  const { schema, ...others } = rest;
  return Object.keys(others).length
    ? undefined
    : { name: UNNAMED_SCHEMA, schema };
}

function schemaFormat(field: string, row: Row | undefined) {
  const { name, description, schema, strict, ...others } = row ?? {};
  const known = absent(strict) || typeof strict === 'boolean';
  if (!row || !known || Object.keys(others).length)
    throw invalidChat(field, FREE_CHAT_DETAILS.jsonSchema);
  checked(field, FREE_CHAT_DETAILS.jsonSchemaName, () => toolName(name));
  const response_format = {
    type: JSON_SCHEMA,
    name,
    ...(typeof description === 'string' && description
      ? { description: shortened(description) }
      : {}),
    ...(strict === true ? { strict } : {}),
  };
  return checked(
    field,
    FREE_CHAT_DETAILS.jsonSchema,
    () =>
      parseRequestOptions({
        response_format: { ...response_format, schema: JSON.stringify(schema) },
      }).response_format,
  );
}

function responseFormat(
  field: string,
  value: unknown,
  format: ChatFormat,
): ResponseFormat | undefined {
  if (absent(value)) return undefined;
  if (!isRow(value)) throw unsupported(field);
  const { type, ...rest } = value;
  if (type === JSON_SCHEMA)
    return schemaFormat(field, schemaFields(rest, format));
  if (format === CHAT_FORMATS.MESSAGES || Object.keys(rest).length)
    throw unsupported(field);
  if (type === PLAIN_TEXT) return undefined;
  if (type === JSON_OBJECT) return { type };
  throw unsupported(field);
}

export function withJson(
  input: FreeChatInput,
  row: Row,
  format: ChatFormat,
): FreeChatInput {
  const { field, value } = askedFormat(row, format);
  if (field === CURRENT_FIELD && !absent(row.output_format))
    throw unsupported(EARLIER_FIELD);
  const response_format = responseFormat(field, value, format);
  if (!response_format) return input;
  if (
    response_format.type === JSON_OBJECT &&
    !input.messages.some(({ content }) => JSON_WORD.test(content))
  )
    throw invalidChat(field, FREE_CHAT_DETAILS.jsonWord);
  const asked = { ...input, options: { ...input.options, response_format } };
  checkInputBytes(asked.messages, countedTools(asked));
  return asked;
}
