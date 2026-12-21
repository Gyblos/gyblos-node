const QUOTE = '"';
const BACKSLASH = '\\';
const ESCAPE_WIDTH = 2;
const WHITESPACE = new Set([' ', '\t', '\n', '\r']);

function literalEnd(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length) {
    const char = text.charAt(index);
    if (char === BACKSLASH) index += ESCAPE_WIDTH;
    else if (char === QUOTE) return index;
    else index += 1;
  }
  return text.length - 1;
}

function nextSignificant(text: string, from: number): string {
  let index = from;
  while (index < text.length && WHITESPACE.has(text.charAt(index))) index += 1;
  return text.charAt(index);
}

export function hasDuplicateKey(text: string): boolean {
  const objects: (Set<string> | null)[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    if (char === '{') objects.push(new Set());
    else if (char === '[') objects.push(null);
    else if (char === '}' || char === ']') objects.pop();
    else if (char === QUOTE) {
      const end = literalEnd(text, index);
      const scope = objects.at(-1);
      if (scope && nextSignificant(text, end + 1) === ':') {
        const key: unknown = JSON.parse(text.slice(index, end + 1));
        if (typeof key === 'string') {
          if (scope.has(key)) return true;
          scope.add(key);
        }
      }
      index = end + 1;
      continue;
    }
    index += 1;
  }
  return false;
}
