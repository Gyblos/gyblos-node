import {
  SECRET_LIMITS,
  SECRET_PEM,
  SECRET_PLACEHOLDER,
} from './secret-constants';
import type { Rewrite } from './secret-json';

export const SECRET_NAME = `${SECRET_PLACEHOLDER.prefix}[0-9a-f]{${SECRET_PLACEHOLDER.hexCharacters}}`;
const PLACEHOLDER = new RegExp(SECRET_NAME, 'gu');
const ASCII = /^[ -~]$/u;
const FIRST_CHARACTER = /^./su;
const PATTERN_SPECIALS = /[.*+?^${}()|[\]\\]/gu;

function escapedUnicode(json: string, hex: (digits: string) => string): string {
  return Array.from({ length: json.length }, (_, at) => {
    const unit = json.charAt(at);
    return ASCII.test(unit)
      ? unit
      : `\\u${hex(Buffer.from(unit, 'utf16le').swap16().toString('hex'))}`;
  }).join('');
}

function encodings(value: string): readonly string[] {
  const json = JSON.stringify(value).slice(1, -1);
  const percent = encodeURIComponent(value);
  const base64 = Buffer.from(value).toString('base64');
  return [
    value,
    json,
    escapedUnicode(json, (digits) => digits),
    escapedUnicode(json, (digits) => digits.toUpperCase()),
    ...[percent, percent.replaceAll('%20', '+')].flatMap((form) => [
      form,
      form.replace(/%[0-9A-F]{2}/gu, (code) => code.toLowerCase()),
    ]),
    base64,
    base64.replaceAll('=', ''),
    Buffer.from(value).toString('base64url'),
  ];
}

export function patternGroups(values: readonly string[]): readonly string[] {
  const groups: string[] = [];
  let size = Infinity;
  const sorted = [...new Set(values)].sort(
    (left, right) => right.length - left.length,
  );
  for (const value of sorted) {
    const source = value.replace(PATTERN_SPECIALS, '\\$&');
    size += source.length;
    if (size > SECRET_LIMITS.patternCharacters) {
      groups.push(source);
      size = source.length;
    } else groups.push(`${groups.pop()}|${source}`);
  }
  return groups;
}

export function declaredPatterns(values: readonly string[]): readonly RegExp[] {
  const forms = values.flatMap((value) =>
    [value, value.normalize('NFC'), value.normalize('NFD')].flatMap(encodings),
  );
  return patternGroups(forms).map((source) => new RegExp(source, 'gu'));
}

const WORD_START = '(?<![A-Za-z0-9](?<!\\\\[nrt]))';
export const wholeWord = (group: string) =>
  `${WORD_START}(?:${group})(?![A-Za-z0-9])`;

interface Span {
  readonly start: number;
  readonly end: number;
  readonly name?: string;
}

export function declaredSpans(
  text: string,
  declared: readonly RegExp[],
): Span[] {
  const spans: Span[] = [];
  for (const pattern of declared) {
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      spans.push({ start: match.index, end: match.index + match[0].length });
      pattern.lastIndex =
        match.index + (FIRST_CHARACTER.exec(match[0])?.[0].length ?? 1);
    }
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
    if (!length) return [...spans, { start: at, end: text.length }];
    if (!literal) spans.push({ start: at, end: at + length, name });
    at += length;
  }
  return spans;
}

export function unwrapped(
  text: string,
  known: ReadonlyMap<string, string>,
): string {
  return text.replace(PLACEHOLDER, (name) => known.get(name) ?? name);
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
