export interface PythonJson {
  text: string;
  string?: string;
  entries?: ReadonlyMap<string, PythonJson>;
}

const TOKENS = /"(?:[^"\\]|\\.)*"|[[\]{}]|[^\s[\]{},:"]+/gu;
const DECIMAL_EXPONENTS = { least: -4, below: 16 } as const;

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

function read(token: string, next: () => string): PythonJson {
  if (token === '{') {
    const entries = new Map<string, PythonJson>();
    for (let key = next(); key !== '}'; key = next())
      entries.set(JSON.parse(key), read(next(), next));
    const fields = [...entries].map(
      ([key, item]) => `${JSON.stringify(key)}: ${item.text}`,
    );
    return { entries, text: `{${fields.join(', ')}}` };
  }
  if (token === '[') {
    const items: string[] = [];
    for (let item = next(); item !== ']'; item = next())
      items.push(read(item, next).text);
    return { text: `[${items.join(', ')}]` };
  }
  if (token.startsWith('"')) {
    const string: string = JSON.parse(token);
    return { string, text: JSON.stringify(string) };
  }
  return { text: /^[-\d]/.test(token) ? numberText(token) : token };
}

export function readPythonJson(json: string): PythonJson {
  JSON.parse(json);
  const tokens = json.match(TOKENS) ?? [];
  let index = 0;
  const next = () => tokens[index++]!;
  return read(next(), next);
}
