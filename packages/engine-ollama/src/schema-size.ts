import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';

import { MODEL_LIMITS } from './constants';

const REFERENCE = '$ref';
const PATTERN = 'pattern';
const DEFINITIONS = ['$defs', 'definitions'];
const ESCAPED = /[~%]/;
const CHOICES = ['anyOf', 'oneOf'];
const LENGTHS = ['minLength', 'maxLength', 'minItems', 'maxItems'];
const NAMES_PER_CHOICE: Readonly<Record<string, number | undefined>> = {
  enum: MODEL_LIMITS.schemaNamesPerChoice,
  type: 1,
};

const isRow = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

function referenced(root: unknown, reference: unknown) {
  if (typeof reference !== 'string') return undefined;
  const [start, ...path] = reference.split('/');
  if (start !== '#' || ESCAPED.test(reference)) return undefined;
  return path.reduce<unknown>(
    (at, key) => (isRow(at) && Object.hasOwn(at, key) ? at[key] : undefined),
    root,
  );
}

const refuse = (): never => {
  throw new EngineError(ENGINE_ERROR_CODES.REJECTED);
};

export function servedSchema(text: string): unknown {
  const root: unknown = JSON.parse(text);
  let left: number = MODEL_LIMITS.maxSchemaValues;
  let length = 0;
  const around = new Set<unknown>();
  const choicesUnder = (value: unknown): number => {
    left -= 1;
    if (value === undefined || left < 0 || around.has(value)) return refuse();
    if (!isRow(value)) return 1;
    around.add(value);
    const open = Object.entries(value).map(([key, inner]) => {
      if (value === root && DEFINITIONS.includes(key)) return 1;
      if (LENGTHS.includes(key) && typeof inner === 'number')
        length += Math.abs(inner);
      if (length > MODEL_LIMITS.maxSchemaLength) return refuse();
      const list = Array.isArray(inner);
      if (key === PATTERN && (list || !isRow(inner))) return refuse();
      if (key === REFERENCE && (list || !isRow(inner)))
        return choicesUnder(referenced(root, inner));
      if (!list) return choicesUnder(inner);
      left -= 1;
      const each = inner.map(choicesUnder);
      if (CHOICES.includes(key))
        return each.reduce((sum, choices) => sum + choices, 0);
      const names = NAMES_PER_CHOICE[key];
      return Math.max(1, ...each, names ? inner.length / names : 1);
    });
    around.delete(value);
    return Math.max(1, ...open);
  };
  return choicesUnder(root) > MODEL_LIMITS.maxSchemaChoices ? refuse() : root;
}
