import { PAYMENT_METHOD } from '../constants';
import type { ChatSession } from './chat-state';
import { CHAT_ROLE } from './constants';
import type { UsageEvent } from './usage-period';
import type { X402View } from './useX402';

export type ChatUsage = UsageEvent & { model: string; chargeAtomic: string };

export function chatUsage(
  conversations: readonly ChatSession[],
  x402: X402View | undefined,
  onOpenChat: (id: string) => void,
): ChatUsage[] {
  const summary = x402?.state.summary;
  if (!summary?.available) return [];
  const byMessage = new Map(
    conversations.flatMap((chat) =>
      chat.messages
        .filter(
          (message) =>
            message.role === CHAT_ROLE.ASSISTANT &&
            message.paymentMethod === PAYMENT_METHOD.USDC,
        )
        .map(
          (message) =>
            [
              message.id,
              { chat, metrics: message.metrics, model: message.model?.name },
            ] as const,
        ),
    ),
  );
  return summary.records.map((record) => {
    const match = byMessage.get(record.id + '-assistant');
    const metrics = match?.metrics;
    const model = record.selectedModel ?? record.policy.model;
    return {
      id: 'usdc-' + (match?.chat.id ?? record.sessionId),
      title: match?.chat.title ?? model,
      at: record.at,
      source: 'Chat',
      model: match?.model ?? model,
      chargeAtomic: record.chargeAtomic,
      tokens:
        metrics?.inputTokens != null && metrics.outputTokens != null
          ? metrics.inputTokens + metrics.outputTokens
          : null,
      ...(match && { open: () => onOpenChat(match.chat.id) }),
    };
  });
}
