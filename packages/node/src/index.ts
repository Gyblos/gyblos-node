// Owns the default seller composition behind the small node lifecycle API.
// Importing the library must not start engines, read wallets or open sockets.

import { sellerChainPayments } from './chain-payments';
import { createNodeLifecycle } from './lifecycle';
import { startSeller } from './seller';

export function createNode(options: Parameters<typeof startSeller>[0] = {}) {
  return createNodeLifecycle(() =>
    startSeller({
      ...options,
      payments: options.payments ?? sellerChainPayments(),
    }),
  );
}
