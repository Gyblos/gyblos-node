import { createHash } from 'node:crypto';

import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type { ToolCall, ToolChatMessage } from '@gyblos/protocol/tools';

import type { PersonalMask } from './personal-data';
import {
  SECRET_COMMAND_NOTICE_START,
  SECRET_COMMAND_REFUSAL,
  SECRET_LIMITS,
} from './secret-constants';
import { isJson } from './secret-json';

const isRefusal = ({ arguments: json }: ToolCall) =>
  json.includes(SECRET_COMMAND_NOTICE_START) &&
  isJson(json) &&
  JSON.stringify(JSON.parse(json)).includes(SECRET_COMMAND_REFUSAL);

function conversation() {
  const hash = createHash('sha256');
  const answers: string[] = [];
  return {
    add(message: ToolChatMessage) {
      if (message.role === FREE_CHAT_ROLES.SYSTEM) return;
      answers.push(JSON.stringify(message));
      if (message.role === FREE_CHAT_ROLES.ASSISTANT) return;
      hash.update(JSON.stringify(answers.splice(0)));
    },
    place: (id: string) => JSON.stringify([hash.copy().digest('hex'), id]),
  };
}

export interface SecretRefusals {
  around(mask: PersonalMask): PersonalMask;
}

export function secretRefusals(): SecretRefusals {
  const refused = new Map<string, string>();
  let bytes = 0;
  const drop = (place: string) => {
    bytes -= Buffer.byteLength(refused.get(place) ?? '');
    refused.delete(place);
  };
  const add = (place: string, json: string) => {
    drop(place);
    const size = Buffer.byteLength(json);
    if (size > SECRET_LIMITS.refusedCallBytes) return;
    refused.set(place, json);
    bytes += size;
    for (const oldest of refused.keys()) {
      if (
        refused.size <= SECRET_LIMITS.refusedCalls &&
        bytes <= SECRET_LIMITS.refusedBytes
      )
        return;
      drop(oldest);
    }
  };
  const asWritten = (messages: readonly ToolChatMessage[]) => {
    const before = conversation();
    const restored = (call: ToolCall) => {
      const json = isRefusal(call)
        ? refused.get(before.place(call.id))
        : undefined;
      return json === undefined ? call : { ...call, arguments: json };
    };
    return messages.map((message): ToolChatMessage => {
      const sent =
        'toolCalls' in message && message.toolCalls?.some(isRefusal)
          ? { ...message, toolCalls: message.toolCalls.map(restored) }
          : message;
      before.add(message);
      return sent;
    });
  };
  return {
    around(mask) {
      let asked: readonly ToolChatMessage[] = [];
      return {
        ...mask,
        sent(input) {
          asked = input.messages;
          return mask.sent({ ...input, messages: asWritten(input.messages) });
        },
        shownCalls(calls) {
          const shown = mask.shownCalls(calls);
          const written = calls.filter((call, index) => {
            const { [index]: result } = shown;
            return result && isRefusal(result) && !isRefusal(call);
          });
          if (!written.length) return shown;
          const now = conversation();
          asked.forEach(now.add);
          for (const { id, arguments: json } of written)
            add(now.place(id), json);
          return shown;
        },
      };
    },
  };
}
