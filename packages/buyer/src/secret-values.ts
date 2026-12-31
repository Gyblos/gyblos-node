import { SECRET_LIMITS, SECRET_PLACEHOLDER } from './secret-constants';

const DOTTED_NAME = /^[A-Za-z_$][\w$]{0,23}(?:\??\.[A-Za-z_$][\w$]{0,23})+$/u;
export const AWS_SECRET = /^(?=.*[a-z])(?=.*[A-Z])[A-Za-z0-9+/]{40}$/u;
const PATH_START = /^(?:[/~@]|\.{1,2}\/|\$\{|\$\w+$)/u;
export const WORDS = /^[a-z]{3,16}(?:[-_.][a-z]{3,16}){2,9}$/u;
const EDGE_MARKS = '!?.,:';
const IDENTIFIER = /^[a-z][A-Za-z_-]*\d{0,3}$/u;
const CAPITALIZED = /^[a-z]*(?:[A-Z][a-z]+)+$/u;
const TEST_RESULT = /(?<![\w.-](?<!\\[nrt]))X?PASS ?(?:: ?|=)$/u;
const TEST_COUNT = /^\d+[,;](?:FAIL|SKIP|ERROR|XFAIL|XPASS|WARN)/iu;
const TEST_NAME =
  /^(?:Test|Benchmark|Example|Fuzz|test)(?=[A-Z_])(?:[A-Za-z_]|\d(?![a-z]))+(?:$|[/#])/u;
const TEST_FILE =
  /^[\w./-]+\.(?:c|cc|cpp|exp|go|js|jsx|php|pl|py|rb|rs|sh|t|test|ts|tsx)$/u;
const TEST_WORDS = /^[a-z]+\d{0,2}(?:_(?:[a-z]+\d{0,2}|\d{1,4})){2,}$/u;
const CODE_VALUE = /^(?:={1,2}[A-Za-z_$][A-Za-z_$.]*|[*&?]+[A-Za-z_]+)$/u;
const FILE_START = /^(?:~?\/|\.{1,2}\/)/u;
const VARIABLE =
  /\$\{|\{\{|^\$|^%\w+%?$|<[^<>]*>|[*•]{3}|^process\.|^:|%\(|^@\w+\/|\($/u;

export function entropyBits(text: string): number {
  const counts = new Map<string, number>();
  for (const character of text)
    counts.set(character, (counts.get(character) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values())
    bits -= (count / text.length) * Math.log2(count / text.length);
  return bits;
}

export function looksRandom(value: string): boolean {
  return (
    (value.match(/\d/gu)?.length ?? 0) >= SECRET_LIMITS.minDigits &&
    entropyBits(value) >= SECRET_LIMITS.minEntropyBits
  );
}

function isValue(value: string): boolean {
  return (
    !value.includes(SECRET_PLACEHOLDER.prefix) &&
    !value.includes('://') &&
    /[A-Za-z]/u.test(value)
  );
}

export function looksSecret(value: string): boolean {
  return (
    isValue(value) &&
    (!PATH_START.test(value) || AWS_SECRET.test(value)) &&
    !DOTTED_NAME.test(value) &&
    looksRandom(value)
  );
}

function mixesCase(value: string): boolean {
  const changes = value.match(/[a-z](?=[A-Z])|[A-Z](?=[a-z])/gu)?.length ?? 0;
  return (
    value.length >= SECRET_LIMITS.minMixedCharacters &&
    changes * SECRET_LIMITS.charactersPerCaseChange >= value.length
  );
}

function isCodeName(value: string): boolean {
  const words = value.match(/[A-Z]/gu)?.length ?? 0;
  return (
    CODE_VALUE.test(value) ||
    (CAPITALIZED.test(value) &&
      value.length >= words * SECRET_LIMITS.minWordCharacters)
  );
}

function withoutEdgeMarks(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && EDGE_MARKS.includes(value.charAt(start))) start += 1;
  while (end > start && EDGE_MARKS.includes(value.charAt(end - 1))) end -= 1;
  return value.slice(start, end);
}

export function looksPassword(value: string): boolean {
  return (
    isValue(value) &&
    !VARIABLE.test(value) &&
    !FILE_START.test(value) &&
    (!DOTTED_NAME.test(value) || /\d$/u.test(value)) &&
    (/[\d!@#%^&*?+=~]/u.test(withoutEdgeMarks(value)) || mixesCase(value)) &&
    entropyBits(value) >= SECRET_LIMITS.minPasswordEntropyBits
  );
}

export function isPlainText(value: string, label: string): boolean {
  if (/^(?!.*curl\s).*[:=]\s?$/su.test(label) && isCodeName(value)) return true;
  return (
    TEST_RESULT.test(label) &&
    [TEST_COUNT, TEST_NAME, TEST_FILE, TEST_WORDS].some((rule) =>
      rule.test(value),
    )
  );
}

export function isRepeatable(value: string): boolean {
  return (
    (value.length >= SECRET_LIMITS.minRandomCharacters && looksRandom(value)) ||
    (value.length >= SECRET_LIMITS.minRepeatedCharacters &&
      !IDENTIFIER.test(value))
  );
}
