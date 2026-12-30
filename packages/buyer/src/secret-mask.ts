import { randomBytes } from 'node:crypto';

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
  SECRET_LIMITS,
  SECRET_PATCH_FIELDS,
  SECRET_PATCH_TOOLS,
  SECRET_PLACEHOLDER,
} from './secret-constants';
import { secretFinder } from './secret-finder';
import { inStrings, isJson, type Rewrite } from './secret-json';
import { declaredPatterns, SECRET_NAME } from './secret-spans';

const { prefix: PREFIX, hexCharacters: HEX } = SECRET_PLACEHOLDER;
const PLACEHOLDER = new RegExp(SECRET_NAME, 'gu');
const JSON_FIELD = /("(?:[^"\\]|\\.)*")(?:(\s*:\s*)("(?:[^"\\]|\\.)*")?)?/gu;
const PATCH_PATH =
  /^(?:\s*(?:\*\*\* |--- |\+\+\+ |Index: )|diff |rename |copy )/u;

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

function secretMask(
  key: Buffer,
  personal: PersonalMask,
  declared: readonly RegExp[],
): PersonalMask {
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
      const finder = secretFinder(key, known, declared);
      const messages = input.messages.map((message) =>
        rewritten(message, finder.found, finder.foundJson),
      );
      const repeated = finder.repeated();
      return personal.sent({
        ...input,
        messages: messages.map((message) =>
          rewritten(message, repeated.text, repeated.json),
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
  declaredValues: readonly string[] = [],
): () => PersonalMask {
  const personal = personalMask(identity);
  const key = randomBytes(SECRET_LIMITS.keyBytes);
  const declared = declaredPatterns(declaredValues);
  return () => secretMask(key, personal, declared);
}
