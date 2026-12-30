import { createHmac } from 'node:crypto';

import {
  SECRET_AFTER_AWS_ID,
  SECRET_FIELDS,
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
import { inJson, type Rewrite } from './secret-json';
import {
  declaredSpans,
  patternGroups,
  recognizedSpans,
  replaceSpans,
  SECRET_NAME,
  unwrapped,
} from './secret-spans';
import {
  AWS_SECRET,
  entropyBits,
  isPlainText,
  isRepeatable,
  looksPassword,
  looksRandom,
  looksSecret,
  WORDS,
} from './secret-values';
import { isSolanaKeypair } from './solana-keypair';

const { prefix: PREFIX, hexCharacters: HEX } = SECRET_PLACEHOLDER;
const CODE_AFTER = /^(?:[([{]|<(?!\/))/u;
const LINE_PREFIXES = [/^\s*\d+(?:\t|→|\||: ?) ?/u, /^[-+]/u] as const;

function labelAt(text: string, at: number, head: string): string {
  const start = at - SECRET_LIMITS.labelCharacters;
  return `${text.slice(Math.max(0, start), at)}${head}`;
}

function hideLabels(
  text: string,
  hide: Rewrite,
  rules: readonly RegExp[],
  accepts: (value: string, label: string) => boolean,
): string {
  return rules.reduce(
    (result, rule) =>
      result.replace(rule, (match, head: string, value: string, at: number) =>
        accepts(value, labelAt(result, at, head)) &&
        !CODE_AFTER.test(result.slice(at + match.length, at + match.length + 2))
          ? `${head}${hide(value)}`
          : match,
      ),
    text,
  );
}
const LABELS = [
  [
    SECRET_PASSWORDS,
    (value: string, label: string) =>
      looksPassword(value) && !isPlainText(value, label),
  ],
  [SECRET_PASSPHRASES, (value: string) => WORDS.test(value)],
  [SECRET_NAMED, looksSecret],
] as const;

function isLabelled(name: string, value: string): boolean {
  if (/\s/u.test(value)) return false;
  if (
    SECRET_FIELDS.password.test(name) &&
    value.length >= SECRET_FIELDS.passwordCharacters &&
    (looksPassword(value) || (/passphrase/iu.test(name) && WORDS.test(value)))
  )
    return true;
  return (
    SECRET_FIELDS.key.test(name) &&
    value.length >= SECRET_FIELDS.keyCharacters &&
    looksSecret(value)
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

function secretHider(key: Buffer, known: Map<string, string>) {
  const labelled = new Set<string>();
  const logins = new Set<string>();
  const hide = (text: string) => {
    const secret = unwrapped(text, known);
    const digest = createHmac('sha256', key).update(secret).digest('hex');
    const placeholder = `${PREFIX}${digest.slice(0, HEX)}`;
    known.set(placeholder, secret);
    return placeholder;
  };
  const hideLabelled = (secret: string, login = false) => {
    if (labelled.size < SECRET_LIMITS.repeatedValues) {
      labelled.add(secret);
      if (login) logins.add(secret);
    }
    return hide(secret);
  };
  const rewrite = (values: readonly string[]): Rewrite => {
    const long = values.filter(
      (value) => value.length > SECRET_LIMITS.patternCharacters,
    );
    const rules = patternGroups(
      values.filter((value) => value.length <= SECRET_LIMITS.patternCharacters),
    ).map((group) => new RegExp(`(${SECRET_NAME})|${group}`, 'gu'));
    return (text) =>
      rules.reduce(
        (result, rule) =>
          result.replace(rule, (match, name?: string) => name ?? hide(match)),
        long.reduce(
          (result, value) => result.replaceAll(value, () => hide(value)),
          text,
        ),
      );
  };
  const repeated = () => ({
    inAnswers: rewrite([...labelled]),
    elsewhere: rewrite(
      [...labelled].filter((value) => logins.has(value) || isRepeatable(value)),
    ),
  });
  return { hide, hideLabelled, repeated };
}

function keypairCheck() {
  const checked = new Map<string, boolean>();
  return (text: string) => {
    const seen = checked.get(text);
    if (seen !== undefined) return seen;
    if (checked.size >= SECRET_LIMITS.keypairChecks) return true;
    const result = isSolanaKeypair(text);
    checked.set(text, result);
    return result;
  };
}

function recognizer({
  hide,
  hideLabelled,
}: Pick<ReturnType<typeof secretHider>, 'hide' | 'hideLabelled'>): Rewrite {
  const keypair = keypairCheck();
  const named = (text: string) =>
    LABELS.reduce(
      (result, [rules, accepts]) =>
        hideLabels(result, (value) => hideLabelled(value), rules, accepts),
      text,
    );
  return (text: string) => {
    let result = text;
    for (const rule of SECRET_PEM)
      result = result.replace(rule, (secret) => hide(plainPem(secret)));
    result = result.replace(
      SECRET_LOGIN,
      (match, head: string, login: string) =>
        login.includes(PREFIX) || login.includes('${')
          ? match
          : `${head}${hideLabelled(login, true)}`,
    );
    result = named(result);
    result = result.replace(
      SECRET_AFTER_AWS_ID,
      (match, head: string, value: string) =>
        AWS_SECRET.test(value) ? `${head}${hideLabelled(value)}` : match,
    );
    for (const start of SECRET_STARTS)
      result = result.replace(start, (secret) =>
        looksRandom(secret) ? hideLabelled(secret) : secret,
      );
    for (const format of SECRET_FORMATS)
      result = result.replace(format, (secret) =>
        entropyBits(secret) >= SECRET_LIMITS.minEntropyBits
          ? hideLabelled(secret)
          : secret,
      );
    for (const rule of Object.values(SECRET_KEYPAIR))
      result = result.replace(rule, (secret) =>
        keypair(secret) ? hideLabelled(secret) : secret,
      );
    return result;
  };
}

export function secretFinder(key: Buffer, known: Map<string, string>) {
  const { hide, hideLabelled, repeated } = secretHider(key, known);
  const recognized = recognizer({ hide, hideLabelled });
  const found = (text: string, declared: readonly RegExp[]) => {
    const result = recognized(text);
    const listed = declaredSpans(text, declared);
    if (!listed.length) return result;
    const spans = [...listed, ...recognizedSpans(text, result, known)];
    return replaceSpans(text, spans, hide);
  };
  return {
    found: (declared: readonly RegExp[]) => {
      const text = (value: string) => found(value, declared);
      return {
        text,
        json: (json: string) =>
          inJson(json, {
            text,
            field: (name, value) =>
              isLabelled(name, value) ? hideLabelled(value) : text(value),
            number: (value) =>
              replaceSpans(value, declaredSpans(value, declared), hide),
          }),
      };
    },
    repeated: () => {
      const { inAnswers, elsewhere } = repeated();
      const rewrites = (text: Rewrite) => ({
        text,
        json: (json: string) =>
          inJson(json, { text, field: (_name, value) => text(value) }),
      });
      return {
        inAnswers: rewrites(inAnswers),
        elsewhere: rewrites(elsewhere),
      };
    },
  };
}
