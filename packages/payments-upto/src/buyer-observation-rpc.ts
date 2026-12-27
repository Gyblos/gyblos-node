// Bounds one read-only payment observation and prevents new RPC reads after cancellation.
import { PAYMENT_ERROR_CODES } from '@gyblos/protocol/constants';
import { PaymentError } from '@gyblos/protocol/payment';

export async function readTogether<First, Second>(
  first: Promise<First>,
  second: Promise<Second>,
): Promise<[First, Second]> {
  second.catch(() => {});
  return [await first, await second];
}

export async function beforeAbort<T>(
  signal: AbortSignal,
  call: () => Promise<T>,
): Promise<T> {
  if (signal.aborted) throw new PaymentError(PAYMENT_ERROR_CODES.UNAVAILABLE);
  let abort = () => {};
  try {
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(new PaymentError(PAYMENT_ERROR_CODES.UNAVAILABLE));
      signal.addEventListener('abort', abort, { once: true });
    });
    return await Promise.race([
      Promise.resolve().then(() => {
        if (signal.aborted)
          throw new PaymentError(PAYMENT_ERROR_CODES.UNAVAILABLE);
        return call();
      }),
      stopped,
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
