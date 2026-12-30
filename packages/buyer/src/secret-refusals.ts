import type { ToolCall, ToolChatMessage } from '@gyblos/protocol/tools';

import type { PersonalMask } from './personal-data';
import { SECRET_COMMAND_REFUSAL, SECRET_LIMITS } from './secret-constants';

const isRefusal = ({ arguments: json }: ToolCall) =>
  json.includes(SECRET_COMMAND_REFUSAL);

export interface SecretRefusals {
  around(mask: PersonalMask): PersonalMask;
}

export function secretRefusals(): SecretRefusals {
  const refused = new Map<string, string | undefined>();
  let characters = 0;
  const drop = (id: string) => {
    characters -= refused.get(id)?.length ?? 0;
    refused.delete(id);
  };
  const add = (id: string, json: string) => {
    const repeated = refused.has(id) && refused.get(id) !== json;
    drop(id);
    if (json.length > SECRET_LIMITS.refusedCharacters) return;
    refused.set(id, repeated ? undefined : json);
    characters += repeated ? 0 : json.length;
    for (const oldest of refused.keys()) {
      if (
        refused.size <= SECRET_LIMITS.refusedCalls &&
        characters <= SECRET_LIMITS.refusedCharacters
      )
        return;
      drop(oldest);
    }
  };
  const asWritten = (message: ToolChatMessage): ToolChatMessage => {
    if (!('toolCalls' in message) || !message.toolCalls?.some(isRefusal))
      return message;
    return {
      ...message,
      toolCalls: message.toolCalls.map((call) => {
        const json = isRefusal(call) ? refused.get(call.id) : undefined;
        return json === undefined ? call : { ...call, arguments: json };
      }),
    };
  };
  return {
    around: (mask) => ({
      ...mask,
      sent: (input) =>
        mask.sent({ ...input, messages: input.messages.map(asWritten) }),
      shownCalls(calls) {
        const shown = mask.shownCalls(calls);
        calls.forEach((call, index) => {
          const { [index]: result } = shown;
          if (result && isRefusal(result) && !isRefusal(call))
            add(call.id, call.arguments);
        });
        return shown;
      },
    }),
  };
}
