import { randomBytes } from 'node:crypto';

import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import {
  TOOL_LIMITS,
  type ToolCall,
  type ToolChatMessage,
} from '@gyblos/protocol/tools';

import { editsFromText } from './file-text';
import { OversizedRequest } from './free-chat-error';
import {
  personalMask,
  type PersonalIdentity,
  type PersonalMask,
} from './personal-data';
import { shownCommand } from './secret-commands';
import { SECRET_LIMITS } from './secret-constants';
import { inContentFields, inPatch, writesFile } from './secret-files';
import { secretFinder } from './secret-finder';
import type { Rewrite } from './secret-json';
import { secretMemory, type SecretMemory } from './secret-memory';
import { secretRefusals, type SecretRefusals } from './secret-refusals';
import { declaredPatterns, SECRET_NAME } from './secret-spans';
import { secretStream } from './secret-stream';

const PLACEHOLDER = new RegExp(SECRET_NAME, 'gu');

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

const callSizes = ({ messages }: FreeExecutionBuildInput) =>
  messages.flatMap((message) =>
    'toolCalls' in message
      ? message.toolCalls.map((call) => Buffer.byteLength(call.arguments))
      : [],
  );

function withinLimits(
  input: FreeExecutionBuildInput,
  sent: FreeExecutionBuildInput,
) {
  const sizes = callSizes(input);
  const outgrown = callSizes(sent).some(
    (size, index) =>
      size > TOOL_LIMITS.jsonBytes &&
      (sizes[index] ?? 0) <= TOOL_LIMITS.jsonBytes,
  );
  if (outgrown) throw new OversizedRequest();
  return sent;
}

function givenBack(known: ReadonlyMap<string, string>, memory: SecretMemory) {
  const own = new Set<string>();
  let values = new Set<string>();
  const inUse = () => {
    if (values.size < known.size) values = new Set(known.values());
    return values;
  };
  return {
    seen(message: ToolChatMessage) {
      if (message.role !== FREE_CHAT_ROLES.ASSISTANT)
        for (const [name] of message.content.matchAll(PLACEHOLDER))
          own.add(name);
      return message;
    },
    remember(name: string, secret: string) {
      if (own.has(name) || memory.has(known.get(name) ?? secret))
        memory.add(secret, inUse());
    },
  };
}

function secretMask(
  key: Buffer,
  personal: PersonalMask,
  declared: readonly RegExp[],
  memory: SecretMemory,
): PersonalMask {
  const known = new Map<string, string>();
  const back = givenBack(known, memory);
  let editor = false;
  const restorer = (): Rewrite => {
    let left: number = SECRET_LIMITS.restoredCharacters;
    return (text) =>
      text.replace(PLACEHOLDER, (name) => {
        const secret = known.get(name);
        if (secret === undefined || secret.length > left) return name;
        left -= secret.length;
        back.remember(name, secret);
        return secret;
      });
  };
  const holdsKey = (text: string) =>
    (text.match(PLACEHOLDER) ?? []).some((name) => known.has(name));
  const stream = () =>
    secretStream(restorer(), back.remember, () => known.size > 0, editor);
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
        return back.seen(rewritten(message, text, json));
      });
      editor = messages.some(
        ({ role, content }) =>
          role === FREE_CHAT_ROLES.SYSTEM && editsFromText(content),
      );
      const repeated = finder.repeated();
      return withinLimits(
        input,
        personal.sent({
          ...input,
          messages: messages.map((message) => {
            const { text, json } =
              message.role === FREE_CHAT_ROLES.ASSISTANT
                ? repeated.inAnswers
                : repeated.elsewhere;
            return rewritten(message, text, json);
          }),
        }),
      );
    },
    shown: (text) => shown(personal.shown(text)),
    shownCalls: (calls: readonly ToolCall[]) =>
      personal.shownCalls(calls).map((call) => {
        const content = restorer();
        return writesFile(call)
          ? { ...call, arguments: inContentFields(call, content) }
          : shownCommand(call, {
              holdsKey,
              patch: (text) => inPatch(text, content),
            });
      }),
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

interface MaskHistory {
  key: Buffer;
  memory: SecretMemory;
  refusals: SecretRefusals;
}

function maskHistory(key: Buffer): MaskHistory {
  return { key, memory: secretMemory(), refusals: secretRefusals() };
}

export function secretMasks(
  identity: PersonalIdentity | undefined,
  declaredValues: readonly string[] = [],
): (keyId?: string, scope?: string | string[] | null) => PersonalMask {
  const personal = personalMask(identity);
  const key = randomBytes(SECRET_LIMITS.keyBytes);
  const declared = declaredPatterns(declaredValues);
  const local = new Map<string | undefined, MaskHistory>();
  const shared = new Map<string, MaskHistory>();
  const forTurn = (state: MaskHistory) =>
    state.refusals.around(
      secretMask(state.key, personal, declared, state.memory),
    );
  return (keyId, scope) => {
    if (scope === undefined) {
      const state = local.get(keyId) ?? maskHistory(key);
      local.set(keyId, state);
      return forTurn(state);
    }
    const id =
      typeof scope === 'string' && /^[a-f0-9]{64}$/.test(scope)
        ? JSON.stringify([keyId, scope])
        : undefined;
    const state =
      (id === undefined ? undefined : shared.get(id)) ??
      maskHistory(randomBytes(SECRET_LIMITS.keyBytes));
    if (id) {
      shared.delete(id);
      shared.set(id, state);
      if (shared.size > SECRET_LIMITS.sharedScopes)
        shared.delete(shared.keys().next().value!);
    }
    return forTurn(state);
  };
}
