export type Rewrite = (text: string) => string;

const JSON_STRING = /"(?:[^"\\]|\\.)*"/gu;
const JSON_SCALAR = /"(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]*/gu;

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

export function inNumbers(json: string, rewrite: Rewrite): string {
  if (!isJson(json)) return json;
  return json.replace(JSON_SCALAR, (literal) => {
    if (literal.startsWith('"')) return literal;
    const changed = rewrite(literal);
    return changed === literal ? literal : JSON.stringify(changed);
  });
}
