import { useEffect } from 'react';

import { PAYMENT_METHOD } from '../constants';
import type { ChatController } from './chat-controller';
import type { X402View } from './useX402';

type Props = {
  chat: ChatController;
  x402?: X402View;
  active: boolean;
  activeId: string;
};

export function useChatStop({ chat, x402, active, activeId }: Props) {
  function stop() {
    const snapshot = chat.getSnapshot();
    const current = snapshot.sessions.find(
      (item) => item.id === snapshot.activeId,
    );
    if (
      current?.paymentRun &&
      current.messages.at(-1)?.paymentMethod === PAYMENT_METHOD.USDC &&
      x402
    ) {
      const id = current.paymentRun.id;
      chat.stopBuyer(current.id, id, () => x402.flush(id));
      void x402.stop(id);
      return;
    }
    chat.stop();
  }
  useEffect(() => {
    if (!active) return;
    function key(event: KeyboardEvent) {
      if (
        event.key === 'Escape' &&
        !event.isComposing &&
        !document.querySelector('dialog[open]')
      )
        stop();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [active, activeId, chat, x402?.stop]);
  return stop;
}
