import { randomBytes } from 'node:crypto';

import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import type { ToolCall, ToolChatMessage } from '@gyblos/protocol/tools';

import {
  personalMask,
  type PersonalIdentity,
  type PersonalMask,
} from './personal-data';
import { shownCommand } from './secret-commands';
import {
  SECRET_CONTENT_FIELDS,
  SECRET_FILE_TOOLS,
  SECRET_LIMITS,
  SECRET_PATCH_FIELDS,
  SECRET_PATCH_TOOLS,
} from './secret-constants';
import { secretFinder } from './secret-finder';
import { inStrings, isJson, type Rewrite } from './secret-json';
import { secretMemory, type SecretMemory } from './secret-memory';
import { declaredPatterns, SECRET_NAME } from './secret-spans';
import { secretStream } from './secret-stream';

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

function secretMask(
  key: Buffer,
  personal: PersonalMask,
  declared: readonly RegExp[],
  memory: SecretMemory,
): PersonalMask {
  const known = new Map<string, string>();
  const restored = (text: string) =>
    text.replace(PLACEHOLDER, (name) => {
      const secret = known.get(name);
      if (secret !== undefined) memory.add(secret);
      return secret ?? name;
    });
  const commands = {
    holdsKey: (text: string) =>
      (text.match(PLACEHOLDER) ?? []).some((name) => known.has(name)),
    content: restored,
    patch: (text: string) => inPatch(text, restored),
  };
  const stream = () => secretStream(restored, () => known.size > 0);
  const shown = (text: string) => {
    const whole = stream();
    return whole.next(text) + whole.flush();
  };
  return {
    sent(input: FreeExecutionBuildInput) {
      const finder = secretFinder(key, known);
      const given = memory.patterns();
      const inAnswers = finder.found([...declared, ...given.inAnswers]);
      const elsewhere = finder.found([...declared, ...given.elsewhere]);
      const messages = input.messages.map((message) => {
        const { text, json } =
          message.role === FREE_CHAT_ROLES.ASSISTANT ? inAnswers : elsewhere;
        return rewritten(message, text, json);
      });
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
          : shownCommand(call, commands),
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
  const memory = secretMemory();
  return () => secretMask(key, personal, declared, memory);
}
