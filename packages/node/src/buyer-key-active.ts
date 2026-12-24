import {
  BUYER_KEY_CODES,
  BuyerApiKeyError,
  type BuyerApiKeySummary,
} from '@gyblos/protocol/buyer-api-keys';

import type { BuyerKeyReservation } from './buyer-api-key-state';

export class BuyerKeyLimitError extends BuyerApiKeyError {
  constructor(readonly returned: Promise<void> | undefined) {
    super(BUYER_KEY_CODES.LIMIT);
  }
}

function signal() {
  let send = () => {};
  const sent = new Promise<void>((resolve) => {
    send = resolve;
  });
  return { send, sent };
}

export class ActiveKeyQuestions extends Map<string, AbortController> {
  private next = signal();
  override delete(id: string) {
    const ended = super.delete(id);
    if (ended) {
      this.next.send();
      this.next = signal();
    }
    return ended;
  }
  returning(
    key: BuyerApiKeySummary,
    pending: readonly BuyerKeyReservation[],
    wanted = '0',
  ) {
    const held = pending
      .filter((item) => item.keyId === key.id && this.has(item.id))
      .reduce((sum, item) => sum + BigInt(item.maxAtomic), 0n);
    const others = BigInt(key.spentAtomic) + BigInt(key.reservedAtomic) - held;
    return held > 0n && others + BigInt(wanted) <= BigInt(key.limitAtomic)
      ? this.next.sent
      : undefined;
  }
}
