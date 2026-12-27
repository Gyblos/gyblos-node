import { parseSellerWait } from '@gyblos/protocol/buyer-api';

export type ListenBuyer = (
  callback: (message: unknown) => void,
) => (() => void) | null;

export function followSellerWait(
  listen: ListenBuyer | undefined,
  queueId: string,
  onSellerBusy: (busy: boolean) => void,
) {
  const stop = listen?.((message) => {
    const busy = parseSellerWait(message, queueId);
    if (busy !== undefined) onSellerBusy(busy);
  });
  return () => stop?.();
}
