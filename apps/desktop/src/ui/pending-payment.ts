import type { ChatController } from './chat-controller';

export type PendingPayment = {
  live(): boolean;
  stopped: Promise<void>;
  check?: () => Promise<boolean>;
  sellerBusy?(busy: boolean): void;
};

export function pendingPayment(
  chat: ChatController,
  sessionId: string,
  id: string,
): PendingPayment {
  const live = () =>
    chat
      .getSnapshot()
      .sessions.some(
        (item) => item.id === sessionId && item.paymentRun?.id === id,
      );
  const stopped = new Promise<void>((resolve) => {
    const unsubscribe = chat.subscribe(() => {
      if (live()) return;
      unsubscribe();
      resolve();
    });
  });
  return {
    live,
    stopped,
    sellerBusy: (busy) => chat.setSellerBusy(sessionId, id, busy),
  };
}
