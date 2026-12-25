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

type NumericOptions = Partial<Record<NumericRequestOption, number>>;
export type RequestOptions = NumericOptions & {
  [REQUEST_OPTIONS.PARALLEL_TOOL_CALLS]?: false;
};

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

export const requestedOptions = (input: {
  options?: RequestOptions;
}): RequestOption[] =>
  Object.values(REQUEST_OPTIONS).filter(
    (name) => input.options?.[name] !== undefined,
  );

export function parseRequestOptions(value: unknown): RequestOptions {
  const names = Object.values(REQUEST_OPTIONS).filter(
    (name) =>
      !!value && typeof value === 'object' && Object.hasOwn(value, name),
  );
  if (!names.length) return controlFail();
  const row = controlObject(value, names);
  const single = REQUEST_OPTIONS.PARALLEL_TOOL_CALLS;
  if (names.includes(single) && row[single] !== false) return controlFail();
  return {
    ...Object.fromEntries(
      NUMERIC_OPTIONS.filter((name) => names.includes(name)).map((name) => {
        const { minimum, maximum } = REQUEST_OPTION_VALUES[name];
        return [name, controlInteger(row[name], minimum, maximum)];
      }),
    ),
    ...(names.includes(single) ? { [single]: false } : {}),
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

export const asksOneToolCall = ({ options }: { options?: RequestOptions }) =>
  options?.[REQUEST_OPTIONS.PARALLEL_TOOL_CALLS] === false;
