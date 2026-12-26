import {
  REQUEST_OPTION_LIMITS,
  REQUEST_OPTION_VALUES,
  REQUEST_OPTIONS,
  type NumericRequestOption,
  type RequestOption,
} from './constants';
import {
  controlArray,
  controlFail,
  controlInteger,
  controlObject,
} from './control-validation';
import {
  parseTools,
  toolMessageBytes,
  toolsBytes,
  type ToolChatMessage,
  type ToolDefinition,
} from './tools';

export type ResponseFormat =
  | { type: typeof REQUEST_OPTIONS.JSON_OBJECT }
  | {
      type: typeof REQUEST_OPTIONS.JSON_SCHEMA;
      name: string;
      description?: string;
      schema: string;
      strict?: true;
    };
type NumericOptions = Partial<Record<NumericRequestOption, number>>;
export type RequestOptions = NumericOptions & {
  [REQUEST_OPTIONS.PARALLEL_TOOL_CALLS]?: false;
  response_format?: ResponseFormat;
};
interface OptionInput {
  options?: RequestOptions;
  tools?: ToolDefinition[];
}

export const NUMERIC_OPTIONS = Object.values(REQUEST_OPTIONS).filter(
  (name): name is NumericRequestOption =>
    Object.hasOwn(REQUEST_OPTION_VALUES, name),
);

const NAME = /^[a-z][a-z0-9_]*$/;

export function parseOptionNames(value: unknown): string[] {
  const names = controlArray(value, REQUEST_OPTION_LIMITS.names).map((name) =>
    typeof name === 'string' &&
    name.length <= REQUEST_OPTION_LIMITS.nameCharacters &&
    NAME.test(name)
      ? name
      : controlFail(),
  );
  if (!names.length || new Set(names).size !== names.length)
    return controlFail();
  return names;
}

export function requestedOptions({
  options = {},
  tools,
}: OptionInput): RequestOption[] {
  const { response_format: format } = options;
  return [
    ...NUMERIC_OPTIONS.filter((name) => options[name] !== undefined),
    ...(asksOneToolCall({ options })
      ? [REQUEST_OPTIONS.PARALLEL_TOOL_CALLS]
      : []),
    ...(format ? [format.type] : []),
    ...(format && tools ? [REQUEST_OPTIONS.JSON_WITH_TOOLS] : []),
  ];
}

const present = <Name extends string>(value: unknown, names: readonly Name[]) =>
  names.filter(
    (name) =>
      !!value && typeof value === 'object' && Object.hasOwn(value, name),
  );

const nestsWithin = (value: unknown, levels: number): boolean =>
  !value ||
  typeof value !== 'object' ||
  (levels > 0 &&
    Object.values(value).every((inner) => nestsWithin(inner, levels - 1)));

function parseResponseFormat(value: unknown): ResponseFormat {
  if (!present(value, ['schema']).length)
    return controlObject(value, ['type']).type === REQUEST_OPTIONS.JSON_OBJECT
      ? { type: REQUEST_OPTIONS.JSON_OBJECT }
      : controlFail();
  const row = controlObject(value, [
    'type',
    'name',
    'schema',
    ...present(value, ['description', 'strict']),
  ]);
  const { name, description, schema, strict } = row;
  if (
    row.type !== REQUEST_OPTIONS.JSON_SCHEMA ||
    (Object.hasOwn(row, 'strict') && strict !== true)
  )
    return controlFail();
  const [parsed] = parseTools([
    {
      name,
      parameters: schema,
      ...(Object.hasOwn(row, 'description') ? { description } : {}),
    },
  ]);
  if (
    !parsed ||
    !nestsWithin(
      JSON.parse(parsed.parameters),
      REQUEST_OPTION_LIMITS.schemaLevels,
    )
  )
    return controlFail();
  const { parameters, ...named } = parsed;
  return {
    type: row.type,
    ...named,
    schema: parameters,
    ...(strict ? { strict: true } : {}),
  };
}

export function parseRequestOptions(value: unknown): RequestOptions {
  const single = REQUEST_OPTIONS.PARALLEL_TOOL_CALLS;
  const names = present(value, [
    ...NUMERIC_OPTIONS,
    single,
    'response_format' as const,
  ]);
  if (!names.length) return controlFail();
  const row = controlObject(value, names);
  if (names.includes(single) && row[single] !== false) return controlFail();
  return {
    ...Object.fromEntries(
      NUMERIC_OPTIONS.filter((name) => names.includes(name)).map((name) => {
        const { minimum, maximum } = REQUEST_OPTION_VALUES[name];
        return [name, controlInteger(row[name], minimum, maximum)];
      }),
    ),
    ...(names.includes(single) ? { [single]: false } : {}),
    ...(names.includes('response_format')
      ? { response_format: parseResponseFormat(row.response_format) }
      : {}),
  };
}

export const optionValues = (
  options: RequestOptions | undefined,
): NumericOptions =>
  Object.fromEntries(
    NUMERIC_OPTIONS.flatMap((name) => {
      const value = options?.[name];
      return value === undefined
        ? []
        : [[name, value / REQUEST_OPTION_VALUES[name].scale]];
    }),
  );

export function countedTools({
  options,
  tools,
}: OptionInput): ToolDefinition[] | undefined {
  const format = options?.response_format;
  if (format?.type !== REQUEST_OPTIONS.JSON_SCHEMA) return tools;
  const { name, description, schema: parameters } = format;
  return [
    ...(tools ?? []),
    {
      name,
      ...(description === undefined ? {} : { description }),
      parameters,
    },
  ];
}

export const conversationBytes = (
  input: OptionInput & { messages: readonly ToolChatMessage[] },
) =>
  input.messages.reduce(
    (bytes, message) => bytes + toolMessageBytes(message),
    toolsBytes(countedTools(input)),
  );

export const asksOneToolCall = ({ options }: { options?: RequestOptions }) =>
  options?.[REQUEST_OPTIONS.PARALLEL_TOOL_CALLS] === false;
