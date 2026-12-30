import { SECRET_PEM, SECRET_PLACEHOLDER } from './secret-constants';
import type { Rewrite } from './secret-json';

export const SECRET_NAME = `${SECRET_PLACEHOLDER.prefix}[0-9a-f]{${SECRET_PLACEHOLDER.hexCharacters}}`;
const PLACEHOLDER = new RegExp(SECRET_NAME, 'gu');
const PATTERN_SPECIALS = /[.*+?^${}()|[\]\\]/gu;

function encodings(value: string): readonly string[] {
  const percent = encodeURIComponent(value);
  const base64 = Buffer.from(value).toString('base64');
  return [
    value,
    JSON.stringify(value).slice(1, -1),
    ...[percent, percent.replaceAll('%20', '+')].flatMap((form) => [
      form,
      form.replace(/%[0-9A-F]{2}/gu, (code) => code.toLowerCase()),
    ]),
    base64,
    base64.replace(/=+$/u, ''),
    Buffer.from(value).toString('base64url'),
  ];
}

export function anyOf(values: readonly string[]): string {
  return [...new Set(values)]
    .sort((left, right) => right.length - left.length)
    .map((value) => value.replace(PATTERN_SPECIALS, '\\$&'))
    .join('|');
}

export function declaredPattern(values: readonly string[]): RegExp | undefined {
  if (!values.length) return undefined;
  const forms = values.flatMap((value) =>
    [value, value.normalize('NFC'), value.normalize('NFD')].flatMap(encodings),
  );
  return new RegExp(anyOf(forms), 'gu');
}

interface Span {
  readonly start: number;
  readonly end: number;
  readonly name?: string;
}

export function declaredSpans(text: string, declared: RegExp): Span[] {
  const spans: Span[] = [];
  const pattern = new RegExp(declared.source, declared.flags);
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    spans.push({ start: match.index, end: match.index + match[0].length });
    pattern.lastIndex = match.index + 1;
  }
  return spans;
}

function secretLength(text: string, at: number, secret: string): number {
  if (text.startsWith(secret, at)) return secret.length;
  for (const rule of SECRET_PEM) {
    const pattern = new RegExp(rule.source, 'uy');
    pattern.lastIndex = at;
    const [found] = pattern.exec(text) ?? [];
    if (found) return found.length;
  }
  return 0;
}

export function recognizedSpans(
  text: string,
  result: string,
  known: ReadonlyMap<string, string>,
): Span[] {
  const spans: Span[] = [];
  let read = 0;
  let at = 0;
  for (const { 0: name, index } of result.matchAll(PLACEHOLDER)) {
    at += index - read;
    read = index + name.length;
    const secret = known.get(name);
    const literal = secret === undefined || text.startsWith(name, at);
    const length = literal ? name.length : secretLength(text, at, secret);
    if (!literal) spans.push({ start: at, end: at + length, name });
    at += length;
  }
  return spans;
}

export function replaceSpans(
  text: string,
  spans: readonly Span[],
  hide: Rewrite,
) {
  let shown = '';
  let at = 0;
  const sorted = [...spans].sort((left, right) => left.start - right.start);
  for (let index = 0; index < sorted.length;) {
    const { start, name } = sorted[index] ?? { start: at };
    let end = sorted[index]?.end ?? at;
    let next = index + 1;
    while ((sorted[next]?.start ?? Infinity) < end) {
      end = Math.max(end, sorted[next]?.end ?? end);
      next += 1;
    }
    const alone = next === index + 1 ? name : undefined;
    shown += text.slice(at, start) + (alone ?? hide(text.slice(start, end)));
    at = end;
    index = next;
  }
  return shown + text.slice(at);
}
