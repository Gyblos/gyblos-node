import { createHmac } from 'node:crypto';

import {
  SECRET_AFTER_AWS_ID,
  SECRET_FORMATS,
  SECRET_KEYPAIR,
  SECRET_LIMITS,
  SECRET_LOGIN,
  SECRET_NAMED,
  SECRET_PASSPHRASES,
  SECRET_PASSWORDS,
  SECRET_PEM,
  SECRET_PLACEHOLDER,
  SECRET_STARTS,
} from './secret-constants';
import { inNumbers, inStrings, type Rewrite } from './secret-json';
import {
  AWS_SECRET,
  entropyBits,
  looksPassword,
  looksRandom,
  looksSecret,
  WORDS,
} from './secret-values';
import { isSolanaKeypair } from './solana-keypair';

const { prefix: PREFIX, hexCharacters: HEX } = SECRET_PLACEHOLDER;
const PATTERN_SPECIALS = /[.*+?^${}()|[\]\\]/gu;
const CODE_AFTER = /^(?:[([{]|<(?!\/))/u;
const LINE_PREFIXES = [/^\s*\d+(?:\t|→|\||: ?) ?/u, /^[-+]/u] as const;

function hideLabels(
  text: string,
  quoted: boolean,
  hide: Rewrite,
  rules: readonly RegExp[],
  accepts: (value: string) => boolean,
): string {
  return rules.reduce(
    (result, rule) =>
      result.replace(rule, (match, head: string, value: string, at: number) =>
        accepts(value) &&
        (!quoted || head.endsWith('"')) &&
        !CODE_AFTER.test(result.slice(at + match.length, at + match.length + 2))
          ? `${head}${hide(value)}`
          : match,
      ),
    text,
  );
}
const LABELS = [
  [SECRET_PASSWORDS, looksPassword],
  [SECRET_PASSPHRASES, (value: string) => WORDS.test(value)],
  [SECRET_NAMED, looksSecret],
] as const;

export function declaredPattern(values: readonly string[]): RegExp | undefined {
  const forms = values.flatMap((value) => {
    const bytes = Buffer.from(value);
    return [
      value,
      encodeURIComponent(value),
      bytes.toString('base64'),
      bytes.toString('base64url'),
    ];
  });
  return forms.length ? anyOf(forms) : undefined;
}

function anyOf(values: readonly string[]): RegExp {
  return new RegExp(
    [...new Set(values)]
      .sort((left, right) => right.length - left.length)
      .map((value) => value.replace(PATTERN_SPECIALS, '\\$&'))
      .join('|'),
    'gu',
  );
}

function plainPem(text: string): string {
  const [first = '', ...rest] = text.split('\n');
  const prefix = LINE_PREFIXES.find(
    (pattern) => rest.length > 0 && rest.every((line) => pattern.test(line)),
  );
  if (!prefix) return text;
  return [first, ...rest.map((line) => line.replace(prefix, ''))].join('\n');
}

export function secretFinder(
  key: Buffer,
  known: Map<string, string>,
  declared: RegExp | undefined,
) {
  const labelled = new Set<string>();
  const checked = new Map<string, boolean>();
  const hide = (secret: string) => {
    const digest = createHmac('sha256', key).update(secret).digest('hex');
    const placeholder = `${PREFIX}${digest.slice(0, HEX)}`;
    known.set(placeholder, secret);
    return placeholder;
  };
  const hideLabelled = (secret: string) => {
    if (labelled.size < SECRET_LIMITS.repeatedValues) labelled.add(secret);
    return hide(secret);
  };
  const keypair = (text: string) => {
    const seen = checked.get(text);
    if (seen !== undefined) return seen;
    if (checked.size >= SECRET_LIMITS.keypairChecks) return true;
    const result = isSolanaKeypair(text);
    checked.set(text, result);
    return result;
  };
  const named = (text: string, quoted = false) =>
    LABELS.reduce(
      (result, [rules, accepts]) =>
        hideLabels(result, quoted, hideLabelled, rules, accepts),
      text,
    );
  const listed = (text: string) =>
    declared ? text.replace(declared, (secret) => hide(secret)) : text;
  const found = (text: string) => {
    let result = listed(text);
    for (const rule of SECRET_PEM)
      result = result.replace(rule, (secret) => hide(plainPem(secret)));
    result = result.replace(
      SECRET_LOGIN,
      (match, head: string, login: string) =>
        login.includes(PREFIX) || login.includes('${')
          ? match
          : `${head}${hideLabelled(login)}`,
    );
    result = named(result);
    result = result.replace(
      SECRET_AFTER_AWS_ID,
      (match, head: string, value: string) =>
        AWS_SECRET.test(value) ? `${head}${hideLabelled(value)}` : match,
    );
    for (const start of SECRET_STARTS)
      result = result.replace(start, (secret) =>
        looksRandom(secret) ? hide(secret) : secret,
      );
    for (const format of SECRET_FORMATS)
      result = result.replace(format, (secret) =>
        entropyBits(secret) >= SECRET_LIMITS.minEntropyBits
          ? hide(secret)
          : secret,
      );
    for (const rule of Object.values(SECRET_KEYPAIR))
      result = result.replace(rule, (secret) =>
        keypair(secret) ? hide(secret) : secret,
      );
    return result;
  };
  const repeated = (): Rewrite => {
    if (!labelled.size) return (text) => text;
    const pattern = anyOf([...labelled]);
    return (text) => text.replace(pattern, (secret) => hide(secret));
  };
  return {
    found,
    foundJson: (json: string) =>
      named(inStrings(inNumbers(json, listed), found), true),
    repeated,
  };
}
