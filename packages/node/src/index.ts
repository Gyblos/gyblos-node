// Owns the default seller composition behind the small node lifecycle API.
// Importing the library must not start engines, read wallets or open sockets.

import { sellerChainPayments } from './chain-payments';
import { createNodeLifecycle } from './lifecycle';
import { startSeller, type SellerStartOptions } from './seller';

export function createNode(options: SellerStartOptions = {}) {
  return createNodeLifecycle(() =>
    startSeller({
      ...options,
      payments: options.payments ?? sellerChainPayments(),
    }),
  );
}
