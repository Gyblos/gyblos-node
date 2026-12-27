import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';

export interface SellerBusyNotice {
  busy(busy: boolean): void;
  asking(): void;
  close(): void;
}

export function sellerBusyNotice(
  tell: (busy: boolean) => void,
): SellerBusyNotice {
  let shown = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const busy = (value: boolean) => {
    close();
    if (value === shown) return;
    shown = value;
    tell(value);
  };
  return {
    busy,
    asking() {
      if (shown)
        timer ??= setTimeout(
          () => busy(false),
          BUYER_ROUTING_DEFAULTS.queueAnswerMs,
        );
    },
    close,
  };
}
