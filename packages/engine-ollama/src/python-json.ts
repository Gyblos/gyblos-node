import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';

import { MODEL_LIMITS } from './constants';
import { TokenizerError } from './tokenizer-error';

export interface PythonJson {
  text: string;
  string?: string;
  entries?: ReadonlyMap<string, PythonJson>;
  items?: readonly PythonJson[];
}

const BRACKETS = '[]{}';
const BETWEEN_TOKENS = ' \t\n\r,:';
const DELIMITERS = `${BRACKETS}${BETWEEN_TOKENS}`;
const DECIMAL_EXPONENTS = { least: -4, below: 16 } as const;

function tokenEnd(json: string, start: number): number {
  let end = start + 1;
  if (json[start] === '"') {
    while (json[end] !== '"') end += json[end] === '\\' ? 2 : 1;
    return end + 1;
  }
  if (BRACKETS.includes(json[start]!)) return end;
  while (end < json.length && !DELIMITERS.includes(json[end]!)) end++;
  return end;
}

function tokensOf(json: string): string[] {
  const tokens: string[] = [];
  for (let start = 0; start < json.length;) {
    if (BETWEEN_TOKENS.includes(json[start]!)) {
      start++;
      continue;
    }
    const end = tokenEnd(json, start);
    tokens.push(json.slice(start, end));
    start = end;
  }
  return tokens;
}

function floatText(value: number): string {
  if (!Number.isFinite(value)) return value < 0 ? '-Infinity' : 'Infinity';
  const [digits, power] = value.toExponential().split('e');
  const exponent = Number(power);
  if (exponent < DECIMAL_EXPONENTS.least || exponent >= DECIMAL_EXPONENTS.below)
    return `${digits}e${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
  const text = Object.is(value, -0) ? '-0' : String(value);
  return text.includes('.') ? text : `${text}.0`;
}

function numberText(token: string): string {
  if (/[.eE]/.test(token)) return floatText(Number(token));
  return token === '-0' ? '0' : token;
}

function read(token: string, next: () => string, depth = 0): PythonJson {
  if (depth > MODEL_LIMITS.maxToolJsonDepth)
    throw new TokenizerError(
      ENGINE_ERROR_CODES.REJECTED,
      'Unsupported content for the chat template.',
    );
  if (token === '{') {
    const entries = new Map<string, PythonJson>();
    for (let key = next(); key !== '}'; key = next())
      entries.set(JSON.parse(key), read(next(), next, depth + 1));
    const fields = [...entries].map(
      ([key, item]) => `${JSON.stringify(key)}: ${item.text}`,
    );
    return { entries, text: `{${fields.join(', ')}}` };
  }
  if (token === '[') {
    const items: PythonJson[] = [];
    for (let item = next(); item !== ']'; item = next())
      items.push(read(item, next, depth + 1));
    return { items, text: `[${items.map(({ text }) => text).join(', ')}]` };
  }
  if (token.startsWith('"')) {
    const string: string = JSON.parse(token);
    return { string, text: JSON.stringify(string) };
  }
  return { text: /^[-\d]/.test(token) ? numberText(token) : token };
}

export function readPythonJson(json: string): PythonJson {
  JSON.parse(json);
  const tokens = tokensOf(json);
  let index = 0;
  const next = () => tokens[index++]!;
  return read(next(), next);
}
