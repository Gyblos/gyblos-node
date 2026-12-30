import { createHmac, randomBytes } from 'node:crypto';

import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import type { ToolCall, ToolChatMessage } from '@gyblos/protocol/tools';

import { linkTracker } from './link-tracker';
import {
  personalMask,
  type PersonalIdentity,
  type PersonalMask,
  type PersonalStream,
} from './personal-data';
import {
  SECRET_CONTENT_FIELDS,
  SECRET_FILE_TOOLS,
  SECRET_FORMATS,
  SECRET_KEYPAIR,
  SECRET_LIMITS,
  SECRET_LOGIN,
  SECRET_NAMED,
  SECRET_PATCH_FIELDS,
  SECRET_PATCH_TOOLS,
  SECRET_PEM,
  SECRET_PLACEHOLDER,
} from './secret-constants';
import { isSolanaKeypair } from './solana-keypair';

type Rewrite = (text: string) => string;

const { prefix: PREFIX, hexCharacters: HEX } = SECRET_PLACEHOLDER;
const PLACEHOLDER = new RegExp(`${PREFIX}[0-9a-f]{${HEX}}`, 'gu');
const JSON_STRING = /"(?:[^"\\]|\\.)*"/gu;
const PATTERN_SPECIALS = /[.*+?^${}()|[\]\\]/gu;
const JSON_FIELD = /("(?:[^"\\]|\\.)*")(?:(\s*:\s*)("(?:[^"\\]|\\.)*")?)?/gu;
const DOTTED_NAME = /^[A-Za-z_$][\w$]{0,23}(?:\??\.[A-Za-z_$][\w$]{0,23})+$/u;
const AWS_SECRET = /^(?=.*[a-z])(?=.*[A-Z])[A-Za-z0-9+/]{40}$/u;
const PATH_START = /^(?:[/~@]|\.{1,2}\/|\$\{|\$\w+$)/u;
const CODE_AFTER = /^[<([{]/u;
const PATCH_PATH =
  /^(?:\s*(?:\*\*\* |--- |\+\+\+ |Index: )|diff |rename |copy )/u;
const LINE_PREFIXES = [/^\s*\d+(?:\t|→|\||: ?) ?/u, /^[-+]/u] as const;

function entropyBits(text: string): number {
  const counts = new Map<string, number>();
  for (const character of text)
    counts.set(character, (counts.get(character) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values())
    bits -= (count / text.length) * Math.log2(count / text.length);
  return bits;
}

function looksSecret(value: string): boolean {
  return (
    !value.includes(PREFIX) &&
    (!PATH_START.test(value) || AWS_SECRET.test(value)) &&
    !value.includes('://') &&
    !DOTTED_NAME.test(value) &&
    /[A-Za-z]/u.test(value) &&
    (value.match(/\d/gu)?.length ?? 0) >= SECRET_LIMITS.minDigits &&
    entropyBits(value) >= SECRET_LIMITS.minEntropyBits
  );
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function inStrings(json: string, rewrite: Rewrite): string {
  if (!isJson(json)) return rewrite(json);
  return json.replace(JSON_STRING, (literal) => {
    const value: unknown = JSON.parse(literal);
    if (typeof value !== 'string') return literal;
    const changed = rewrite(value);
    return changed === value ? literal : JSON.stringify(changed);
  });
}

function inContentFields(call: ToolCall, rewrite: Rewrite): string {
  const json = call.arguments;
  if (!isJson(json)) return json;
  const patches = SECRET_PATCH_TOOLS.has(call.name.toLowerCase());
  return json.replace(
    JSON_FIELD,
    (whole, name: string, colon?: string, literal?: string) => {
      if (!colon || !literal || !SECRET_CONTENT_FIELDS.has(name.slice(1, -1)))
        return whole;
      const inField =
        patches || SECRET_PATCH_FIELDS.has(name.slice(1, -1))
          ? (text: string) => inPatch(text, rewrite)
          : rewrite;
      return `${name}${colon}${inStrings(literal, inField)}`;
    },
  );
}

function inPatch(text: string, rewrite: Rewrite): string {
  return text
    .split('\n')
    .map((line) => {
      if (PATCH_PATH.test(line)) return line;
      const mark = /^[-+ ]/u.exec(line)?.[0] ?? '';
      return rewrite(line).replaceAll('\n', `\n${mark}`);
    })
    .join('\n');
}

function plainPem(text: string): string {
  const [first = '', ...rest] = text.split('\n');
  const prefix = LINE_PREFIXES.find(
    (pattern) => rest.length > 0 && rest.every((line) => pattern.test(line)),
  );
  if (!prefix) return text;
  return [first, ...rest.map((line) => line.replace(prefix, ''))].join('\n');
}

function rewritten(
  message: ToolChatMessage,
  text: Rewrite,
  json: Rewrite,
): ToolChatMessage {
  const content = text(message.content);
  if (!('toolCalls' in message) || !message.toolCalls)
    return { ...message, content };
  return {
    ...message,
    content,
    toolCalls: message.toolCalls.map((call) => ({
      ...call,
      arguments: json(call.arguments),
    })),
  };
}

function heldLength(text: string): number {
  const longest = Math.min(text.length, PREFIX.length + HEX - 1);
  for (let length = longest; length > 0; length -= 1) {
    const tail = text.slice(-length);
    if (
      PREFIX.startsWith(tail) ||
      (tail.startsWith(PREFIX) &&
        /^[0-9a-f]*$/u.test(tail.slice(PREFIX.length)))
    )
      return length;
  }
  return 0;
}

function secretFinder(key: Buffer, known: Map<string, string>) {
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
    SECRET_NAMED.reduce(
      (result, rule) =>
        result.replace(
          rule,
          (match, head: string, value: string, at: number) =>
            looksSecret(value) &&
            (!quoted || head.endsWith('"')) &&
            !CODE_AFTER.test(result.charAt(at + match.length))
              ? `${head}${hideLabelled(value)}`
              : match,
        ),
      text,
    );
  const found = (text: string) => {
    let result = text;
    for (const rule of SECRET_PEM)
      result = result.replace(rule, (secret) => hide(plainPem(secret)));
    result = result.replace(
      SECRET_LOGIN,
      (match, head: string, login: string) =>
        login.includes(PREFIX) ? match : `${head}${hideLabelled(login)}`,
    );
    result = named(result);
    for (const format of SECRET_FORMATS)
      result = result.replace(format, (secret) => hide(secret));
    for (const rule of Object.values(SECRET_KEYPAIR))
      result = result.replace(rule, (secret) =>
        keypair(secret) ? hide(secret) : secret,
      );
    return result;
  };
  const repeated = (): Rewrite => {
    if (!labelled.size) return (text) => text;
    const values = [...labelled]
      .sort((left, right) => right.length - left.length)
      .map((value) => value.replace(PATTERN_SPECIALS, '\\$&'));
    const pattern = new RegExp(values.join('|'), 'gu');
    return (text) => text.replace(pattern, (secret) => hide(secret));
  };
  return {
    found,
    foundJson: (json: string) => named(inStrings(json, found), true),
    repeated,
  };
}

function secretMask(key: Buffer, personal: PersonalMask): PersonalMask {
  const known = new Map<string, string>();
  const restored = (text: string) =>
    text.replace(PLACEHOLDER, (name) => known.get(name) ?? name);
  const stream = (): PersonalStream => {
    let pending = '';
    const links = linkTracker();
    const settle = (text: string) => {
      let shown = '';
      let at = 0;
      for (const { 0: name, index } of text.matchAll(PLACEHOLDER)) {
        const before = text.slice(at, index);
        links.pass(before);
        shown += before + (links.inside() ? name : restored(name));
        links.pass(name);
        at = index + name.length;
      }
      links.pass(text.slice(at));
      return shown + text.slice(at);
    };
    return {
      next(fragment) {
        if (!known.size) return fragment;
        pending += fragment;
        const ready = pending.length - heldLength(pending);
        const shown = settle(pending.slice(0, ready));
        pending = pending.slice(ready);
        return shown;
      },
      flush() {
        const shown = settle(pending);
        pending = '';
        return shown;
      },
    };
  };
  const shown = (text: string) => {
    const whole = stream();
    return whole.next(text) + whole.flush();
  };
  return {
    sent(input: FreeExecutionBuildInput) {
      const finder = secretFinder(key, known);
      const messages = input.messages.map((message) =>
        rewritten(message, finder.found, finder.foundJson),
      );
      const repeated = finder.repeated();
      return personal.sent({
        ...input,
        messages: messages.map((message) =>
          rewritten(message, repeated, repeated),
        ),
      });
    },
    shown: (text) => shown(personal.shown(text)),
    shownCalls: (calls: readonly ToolCall[]) =>
      personal.shownCalls(calls).map((call) =>
        SECRET_FILE_TOOLS.has(call.name.toLowerCase())
          ? {
              ...call,
              arguments: inContentFields(call, restored),
            }
          : call,
      ),
    stream() {
      const paths = personal.stream();
      const secrets = stream();
      return {
        next: (fragment) => secrets.next(paths.next(fragment)),
        flush: () => secrets.next(paths.flush()) + secrets.flush(),
      };
    },
  };
}

export function secretMasks(
  identity: PersonalIdentity | undefined,
): () => PersonalMask {
  const personal = personalMask(identity);
  const key = randomBytes(SECRET_LIMITS.keyBytes);
  return () => secretMask(key, personal);
}
