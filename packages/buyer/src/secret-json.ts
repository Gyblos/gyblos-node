export type Rewrite = (text: string) => string;

const JSON_STRING = /"(?:[^"\\]|\\.)*"/gu;
const JSON_TOKEN =
  /("(?:[^"\\]|\\.)*")(?:(\s*:\s*)("(?:[^"\\]|\\.)*")?)?|-?\d[\d.eE+-]*/gu;

export function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export function inStrings(json: string, rewrite: Rewrite): string {
  if (!isJson(json)) return rewrite(json);
  return json.replace(JSON_STRING, (literal) => {
    const value: unknown = JSON.parse(literal);
    if (typeof value !== 'string') return literal;
    const changed = rewrite(value);
    return changed === value ? literal : JSON.stringify(changed);
  });
}

interface JsonRewrite {
  readonly text: Rewrite;
  readonly field: (name: string, value: string) => string;
  readonly number?: Rewrite;
}

const decoded = (literal: string) => String(JSON.parse(literal));

function encoded(literal: string, value: string): string {
  return value === decoded(literal) ? literal : JSON.stringify(value);
}

export function inJson(
  json: string,
  { text, field, number }: JsonRewrite,
): string {
  if (!isJson(json)) return text(json);
  return json.replace(
    JSON_TOKEN,
    (token, first?: string, colon = '', second?: string) => {
      if (first === undefined) {
        const changed = number?.(token) ?? token;
        return changed === token ? token : JSON.stringify(changed);
      }
      const name = decoded(first);
      const head = `${encoded(first, text(name))}${colon}`;
      return second === undefined
        ? head
        : `${head}${encoded(second, field(name, decoded(second)))}`;
    },
  );
}
