import { useSyncExternalStore } from 'react';

import { ActivitySessions } from './ActivitySessions';
import type { ChatController } from './chat-controller';
import { PagePanel } from './UI';
import type { X402View } from './useX402';

type Props = {
  x402?: X402View;
  chat: ChatController;
  onOpenChat(id: string): void;
};
export function Activity({ x402, chat, onOpenChat }: Props) {
  const { sessions: conversations } = useSyncExternalStore(
    chat.subscribe,
    chat.getSnapshot,
  );
  return (
    <PagePanel>
      <ActivitySessions
        conversations={conversations}
        x402={x402}
        onOpenChat={onOpenChat}
      />
    </PagePanel>
  );
}
